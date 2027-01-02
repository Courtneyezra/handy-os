import { reviewSkuDraft } from './sku-auto-send';
import { awaitsRelease, quoteReviewReasons, reviewOf, tenantWouldPay, type QuoteReview } from './review';
import { assertCommercialSelection, monitorCommercialPricing } from './commercial-policy';
/**
 * THE ONE PRICE WRITER. A price is stored in exactly this file. Every price it stores is one the
 * engine computed, or the reissue rule's fixed step from one, except `recordImportedQuote`, which
 * stores a price the current app already charged, as version 1, at cutover. `draftQuote` stores the
 * engine's own draft, `approveOrEditQuote` stores what the engine makes of a person's change to the
 * inputs, `reissueQuote` stores a lapsed quote again at the price the rule gives. The lint refuses a
 * write to the quote tables from anywhere else (eslint.config.mjs).
 *
 *   draftQuote            an estimate, priced by the engine, as the quote's draft version
 *   approveOrEditQuote    the operator approves a version as it stands, or changes its time,
 *                         materials or lines, and the engine recalculates. The assigned handyman
 *                         adds only extra work (`kind: 'extra_work'`): it is offered to the customer,
 *                         or held for the operator outside the envelope, and does not replace the
 *                         quote that stands until they accept it
 *   decideHeldQuote       the operator approves or declines a held version, and closes that exception
 *   declineUnsentQuote    the operator closes a quote that never reached the customer, sending nothing
 *   reviseHeldPrice       the operator changes a price held for its check (ruling 159); the engine
 *                         recalculates and the result is held again
 *   releaseHeldPrice      the operator passes a held price: the system approves it and it is sent
 *   passUnheldPrice       the operator's Send of an unsent draft counts as its check
 *   acceptOfferedQuote    the customer accepts extra work; that version then replaces the one that stood
 *   declineOfferedQuote   the customer declines extra work; the quote that stood is untouched
 *   reissueQuote          a version whose price lock lapsed is issued again when someone asks:
 *                         once at five per cent more, then once more at that price
 *   recordImportedQuote   a price the current app already charged, stored as version 1. The engine
 *                         does not recompute it. A draft can be repriced when someone approves it;
 *                         a price that was already sent stays, and a person stands behind it
 *
 * A version's prices are never changed: every change is a new version that supersedes. Each row is
 * written with its event in the same transaction, through the one event path.
 */
import {
  contributionBasis,
  loadEconomicsContext,
  prepareEconomics,
  quotePaymentTerms,
  economicsLinesAtTotal,
  raiseQuoteEconomics,
  clearQuoteEconomics,
  withQuoteEconomics,
  QuoteEconomicsError,
  type EconomicsLine,
  type PreparedEconomics,
  type ContributionBasis,
  type EconomicsContext,
} from './economics';
import { EmergencyMinimumSchema, emergencyMinimumForLines } from './emergency-charge';
import { createHash, randomUUID } from 'node:crypto';
import {
  STAGES_BEFORE_ACCEPTANCE,
  refuseProductionHost,
  type ManualQuotePreview,
  ManualQuoteRequest,
  MAX_LINE_MINUTES,
  MAX_MATERIAL_QUANTITY,
  MAX_MATERIALS_PER_LINE,
  MAX_TITLE_LENGTH,
  type ManualQuoteDraft,
  type ManualQuoteWords,
  type ManualQuoteJob,
  type ManualQuoteMaterial,
  agentActor,
  RETIRED_CARDS_ACTOR,
  isJobCategory,
  isUuid,
  subcategoriesAcross,
  subcategoriesFor,
  exceptionKey,
  partyActor,
  quoteLinkSendKeys,
  type Actor,
  type EnvelopeBreachKind,
  type JobCategory,
  type JobStage,
  type QuoteReissueKind,
  type RedactionReason,
  type QuoteApprovalSource,
  type QuoteVersionStatus,
  type ServiceOption,
  type TimeChangeReason,
} from '@handy-os/contracts';
import {
  appendEvent,
  DuplicateEventError,
  contactOfJob,
  enqueueJob,
  queueSchema,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { sendStatusesByKey, whichJobHolds, customerInputSequence } from '@handy-os/comms';
import {
  titleUntitledJob,
  hasPendingQuoteInput,
  namesGasWork,
  quoteHeldForPerson,
  raiseException,
  raiseOutsideGuardrails,
  raiseReceiptToCheck,
  resolveException,
} from '@handy-os/desk';
import {
  checkEnvelope,
  depositFor,
  diffQuoteVersions,
  type DiffableLine,
  foldDeltaIntoLines,
  allocateBucketsToLines,
  lineMaterialsAtMarkup,
  replayPriceFactors,
  withAlternatives,
  flexTierPrices,
  commercialIsActive,
  CommercialEnvelopeError,
  serviceOptionEntry,
  type ChosenServiceOption,
  type PriceFactorBasis,
  type FactoredPrice,
  nextReissue,
  reissuedTotalPence,
  stepMinutesFor,
  vatWithin,
  type EnvelopeResult,
} from '@handy-os/domain';
import {
  addressesOfParty,
  can,
  handRepairToLandlord,
  treeHomeUnproven,
  loadPrincipal,
  PermissionDeniedError,
} from '@handy-os/identity';
import {
  closeCheckoutsOfVersion,
  IMPORTED_FLAG,
  keptBeyondQuote,
  linesTakenOffByHand,
  noteReplacedPaidVersion,
  optionPurchaseCause,
  reviseAgreedPay,
  standingPayPence,
  pricedLinesOfQuote,
  type PaymentTerms,
} from '@handy-os/money';
import { dayCapacity, dayFits, eligibleForJob, SLOT_CAPACITY_MIN, diaryMinutes } from '@handy-os/scheduling';
import { and, eq, inArray, isNull, max, sql } from 'drizzle-orm';
import { z } from 'zod';
import { reprice, SkuResolutionError, UnknownMaterialError } from './engine';
import { findMoneyInText, type QuoteEstimate } from './estimator';
import { buildFallbackSummary, joinNaturally } from './pricing-model';
import {
  getLayoutTier,
  materialSourceOf,
  STANDARD_SIGNALS,
  type ContextualSignals,
  type PricedLine,
  type PricedMaterial,
  type PricedTotals,
  type QuoteMessaging,
} from './engine-types';
import { priceEstimate, type PricedEstimate } from './estimate-pricing';
import type { ModelClient } from './model';
import {
  planEdit,
  UnknownReceiptError,
  handymanEditLimits,
  validateQuoteEdit,
  type BaseLine,
  type EditPlan,
  type Editor,
  type LineFacts,
  type PlannedLine,
  type QuoteEdit,
} from './quote-edit';
import { loadPriceLock } from './quote-links';
import { landlordQuoteOf } from './tenant-quote';
import {
  acceptedPriceOf,
  findEngineDraft,
  loadQuoteVersion,
  longestPickMinutes,
  type AcceptedPrice,
  type DraftedQuote,
  type QuoteLineView,
  type QuoteVersionView,
} from './quotes';
import {
  dateRouteChosenOf,
  eveningChosenOf,
  eveningFeeOf,
  eveningMoveOf,
  ownPriceOf,
  payOf,
  type DateRouteChosen,
} from './pay';
import {
  isServiceOptionLine,
  optionsAddedAfterBooking,
  priceServiceOptions,
  SERVICE_OPTION_CATEGORY,
  serviceOptionOfLine,
  serviceOptionsLeft,
  serviceOptionsOffered,
  serviceOptionsSettingsVersion,
  serviceOptionVatRateBps,
  type PricedServiceOption,
} from './service-options';
import { loadPricingSettings, type PricingSettings } from './settings';
import { loadSkuLookup } from './sku';
import { skuCodeOf, skuRef } from './agent-reads';
import {
  dateRouteEntry,
  dateTierEntry,
  flexConfigForPricing,
  assertAcceptedCommercialEnvelope,
  assertCommercialEnvelope,
  flexDaysOf,
  bandedDays,
  flexOptionsOf,
  flexDiscountBasisOf,
  flexOptionsFor,
  priorityTierEntry,
  routeBandFor,
  pricedBands,
  pricedHandymenFor,
  type FlexDays,
  type FlexOptions,
} from './flex-options';
import { loneVisitForVersion, withLoneVisit } from './lone-visit';
import {
  loadEmergencyRate,
  loadEveningFeePence,
  loadEveningPriorityFeePence,
  loadFlexConfig,
  loadPriceCard,
  loadServiceOptionsConfig,
  PriceCardSchema,
  PriceFactorInputsSchema,
  PriceFactorsConfigSchema,
  EmergencyRateSchema,
  PayTiersSchema,
} from './quote-agent-settings';
import { priceFactorInputsFor, type PricingContext } from './price-factor-inputs';
import {
  LEGACY_RATE_CARD_FACTORS,
  priceCardOfRateCard,
  priceLinesAtPriceCard,
  settingsVersionOf,
  type RateCardTotals,
} from './rate-card-pricing';
import { payBasisFor, rateCardFor } from './rate-cards';
import { judgeInstantPrice, overrideInstantPrice } from './picks';

const {
  assignments,
  checkouts,
  businesses,
  documents,
  events,
  estimateAdjustments,
  extraWork,
  invoices,
  jobs,
  quotes,
  quoteVersions,
  quoteLines,
  quoteLineMaterials,
  siteQuotes,
} = schema;

/** The actor a draft names: the engine. It drafts; it never approves. */
export const PRICING_ENGINE: Actor = agentActor('pricing-engine');

// ---------------------------------------------------------------- what can be refused

export class JobNotFoundError extends Error {
  constructor(readonly jobId: string) {
    super(`this business has no job ${jobId}`);
    this.name = 'JobNotFoundError';
  }
}

export class QuoteVersionNotFoundError extends Error {
  constructor(readonly versionId: string) {
    super(`this business has no quote version ${versionId}`);
    this.name = 'QuoteVersionNotFoundError';
  }
}

/** The version is not the one that stands any more: something replaced it while the screen was open. Reload. */
export class StaleQuoteVersionError extends Error {
  constructor(
    readonly versionId: string,
    readonly status: QuoteVersionStatus,
    expected: string,
  ) {
    super(`quote version ${versionId} is ${status}, not ${expected}: reload the quote`);
    this.name = 'StaleQuoteVersionError';
  }
}

/** The edit is not one a person may make. Nothing was priced and nothing was stored. */
export class QuoteEditRejectedError extends Error {
  constructor(readonly errors: readonly string[]) {
    super(`the edit was refused: ${errors.join(' ')}`);
    this.name = 'QuoteEditRejectedError';
  }
}

// ---------------------------------------------------------------- writing a version

const AdjustmentSchema = z.object({
  name: z.enum(['carried_forward', 'reissue_uplift', 'economics_discount_limit']),
  version: z.number().int(),
  priorVersionId: z.string().uuid(),
  lineKey: z.string(),
  amountPence: z.number().int(),
});

/** What a version remembers of how it was priced, so an edit prices under the same conditions. */
const PricingRecord = z.looseObject({
  emergencyRate: EmergencyRateSchema.optional(),
  emergencyMinimum: EmergencyMinimumSchema,
  signals: z
    .object({
      urgency: z.enum(['standard', 'priority', 'emergency']),
      materialsSupply: z.enum(['customer_supplied', 'we_supply', 'labor_only']),
      timeOfService: z.enum(['standard', 'after_hours', 'weekend']),
      isReturningCustomer: z.boolean(),
      previousJobCount: z.number(),
      previousAvgPricePence: z.number(),
    })
    .catch(STANDARD_SIGNALS),
  visitCount: z.number().optional().catch(undefined),
  travelDistanceMiles: z.number().optional().catch(undefined),
  batchDiscountPercent: z.number().optional().catch(undefined),
  batchDiscountReasoning: z.string().optional().catch(undefined),
  scheduledDate: z.string().optional().catch(undefined),
  /** `rate_card`: the quote agent's draft, priced at `rateCard` (WP5); an edit is priced at it again. */
  engine: z.enum(['rate_card']).optional().catch(undefined),
  rateCard: z
    .object({
      hourlyPence: z.number().int().positive(),
      minimumChargePence: z.number().int().min(0),
      materialsMarkupBps: z.number().int().min(0),
    })
    .optional()
    .catch(undefined),
  /**
   * What a version priced at Handy's price card prices again with (`priceWithFactors`): the card, the
   * rules and what they read. Not caught: a record that cannot be read again must not be priced
   * without its rules. A version priced before the price card has `rateCard` instead.
   */
  factorBasis: z
    .looseObject({
      pipeline: z.number(),
      card: PriceCardSchema,
      config: PriceFactorsConfigSchema,
      inputs: PriceFactorInputsSchema,
      lineOrder: z.array(z.string()).optional(),
      adjustments: z.array(AdjustmentSchema).optional(),
      alternatives: z
        .array(
          z.looseObject({
            replaces: z.string(),
            line: z.looseObject({ key: z.string() }),
            adjustments: z.array(AdjustmentSchema).optional(),
          }),
        )
        .optional(),
    })
    .optional(),
  /** The handyman's own rate card: his pay, never the customer's price (call C5a). */
  payRateCard: z
    .object({
      hourlyPence: z.number().int().positive(),
      minimumChargePence: z.number().int().min(0),
      materialsMarkupBps: z.number().int().min(0),
    })
    .optional()
    .catch(undefined),
  /** The pay tiers the version pays him by, when he has no hourly card: kept as they were priced. */
  payTiers: PayTiersSchema.optional().catch(undefined),
  payRateCardRef: z.string().optional().catch(undefined),
});

interface LineToWrite {
  priced: PricedLine;
  facts: LineFacts;
}

/** An either-or option: priced as it would be in the place of the line it replaces, and counted in nothing. */
interface AlternativeToWrite extends LineToWrite {
  /** The key of the counted line of its pair. */
  insteadOf: string;
  /** What names the pair on both rows: the first offered line's key. */
  eitherOr: string;
}

interface VersionToWrite {
  /** Each names a line of `lines`; the version's totals leave them out. */
  alternatives?: AlternativeToWrite[];
  preservedLines?: QuoteLineView[];
  at?: Date;
  id: string;
  quoteId: string;
  jobId: string;
  versionNo: number;
  status: 'draft' | 'revision' | 'offered' | 'approved' | 'held';
  supersedesVersionId: string | null;
  scopeVersion: number;
  createdBy: Actor;
  approvedBy: Actor | null;
  envelope: EnvelopeResult | null;
  engineTotalPence: number;
  totals: PricedTotals;
  depositPence: number;
  band: { lowPence: number; highPence: number } | null;
  pricing: Record<string, unknown>;
  handymanLabourSharePercent?: number;
  messaging: QuoteMessaging | null;
  vatRateBps: number;
  lines: LineToWrite[];
  /** The same when the same change is retried. */
  idempotencyKey: string;
  /** The quote agent's open questions and plain-English explanation (WP5). Absent, a superseding version keeps its base's. */
  openQuestions?: unknown[];
  explanation?: string | null;
  /** The handyman whose rate card priced it. Absent, a superseding version keeps its base's. */
  pricedFor?: Actor | null;
  /** The days each date tier offers. Absent, a superseding version keeps its base's days, repriced. */
  flexDays?: FlexDays | null;
  /**
   * Keeps this write off the handymen's Feed. A price carried over from the old app waits for its next
   * version: posting it starts the offer clocks, which can alert handymen, write to the customer and
   * raise the job to the desk.
   */
  unposted?: boolean;
}

const materialRefOf = (m: PricedMaterial): string =>
  m.skuCode
    ? skuRef(m.skuCode)
    : m.receiptDocumentId
      ? `receipt:${m.receiptDocumentId}`
      : m.estimate
        ? `allowance:${m.name}`
        : `receipt:${m.name}`;

/**
 * Whether a line keeps diary time for a materials trip (`quote_lines.requires_material_collection`):
 * it has a part we supply. A part the customer supplies needs none, nor does one already bought (a
 * receipt). The mark is the diary's alone and never an input to a price.
 */
const suppliesParts = (materials: readonly PricedMaterial[]): boolean =>
  materials.some((material) => !material.customerSupplies && !material.receiptDocumentId);

const diffableOf = (
  line: Pick<
    QuoteLineView,
    'lineKey' | 'description' | 'minutes' | 'labourPence' | 'materialsPence' | 'materials'
  >,
): DiffableLine => ({
  lineKey: line.lineKey,
  description: line.description,
  minutes: line.minutes,
  labourPence: line.labourPence,
  materialsPence: line.materialsPence,
  materials: line.materials.map((m) => ({ ref: materialRefOf(m), quantity: m.quantity })),
});

async function pendingFlexRefresh(
  scope: BusinessScope,
  version: QuoteVersionView,
  type: 'quote.refresh_flex' | 'quote.flex_refresh' = 'quote.refresh_flex',
): Promise<boolean> {
  const days = flexDaysOf(version.flexOptions);
  if (type === 'quote.refresh_flex' && (!days || Object.values(days).some((list) => list?.length)))
    return false;
  const [pending] = await scope.tx
    .select({ id: queueSchema.queueJobs.id })
    .from(queueSchema.queueJobs)
    .where(
      and(
        eq(queueSchema.queueJobs.businessId, scope.businessId),
        inArray(
          queueSchema.queueJobs.dedupeKey,
          type === 'quote.flex_refresh'
            ? [`${type}:${version.id}`, `${type}:${version.id}:approved`]
            : [`${type}:${version.id}`],
        ),
        eq(queueSchema.queueJobs.status, 'pending'),
      ),
    );
  return !!pending;
}

async function fittingFlexDays(
  scope: BusinessScope,
  days: FlexDays,
  party: string | null,
  minutes: number,
  now: Date,
): Promise<FlexDays> {
  const fitting: FlexDays = {};
  for (const [tier, offered] of Object.entries(days)) {
    const kept = [];
    for (const day of offered ?? []) {
      if (!party || minutes <= 0 || minutes > SLOT_CAPACITY_MIN.full_day) continue;
      // A day priced for another handyman stays checked against his diary, not the quote's.
      const capacity = await dayCapacity(
        scope,
        { contractorPartyId: day.handyman ?? party.slice(6), day: day.date },
        now,
      );
      if (!capacity.offered || !dayFits(capacity, minutes)) continue;
      kept.push({
        ...day,
        ...(day.slot
          ? {
              slot:
                minutes > SLOT_CAPACITY_MIN.am
                  ? 'full_day'
                  : day.slot === 'pm' && capacity.freeMinutes.pm >= minutes
                    ? 'pm'
                    : capacity.freeMinutes.am >= minutes
                      ? 'am'
                      : 'pm',
            }
          : {}),
      });
    }
    fitting[tier as keyof FlexDays] = kept;
  }
  return fitting;
}

/**
 * How a write of suggested days treats the days the version holds: `set` the first suggestion (once
 * per version), `retain` the inherited days the planner still verifies (once per version), or
 * `renew` the suggestions on the standing version whenever they need refreshing.
 */
type FlexWrite = 'set' | 'retain' | 'renew';

async function writeQuoteFlexDays(
  db: Database,
  context: BusinessContext,
  input: { versionId: string; pricedFor: string; minutes: number; days: FlexDays },
  now: Date = new Date(),
  mode: FlexWrite = 'set',
): Promise<boolean> {
  const retainInherited = mode === 'retain';
  return withQuoteEconomics(db, context, async (scope) => {
    await scope.tx
      .select({ id: quoteVersions.id })
      .from(quoteVersions)
      .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, input.versionId)))
      .for('update');
    const version = await loadQuoteVersion(scope, input.versionId);
    if (
      !version ||
      !['draft', 'held', 'approved', 'offered'].includes(version.status) ||
      version.pricedFor !== input.pricedFor ||
      longestPickMinutes(version.lines, version.alternatives) !== input.minutes
    )
      return false;
    if (mode !== 'set' && (await liveVersions(scope, version.quoteId)).current?.id !== version.id)
      return false;
    const key =
      mode === 'renew'
        ? `quote.flex_renewed:${version.id}:${randomUUID()}`
        : retainInherited
          ? `quote.flex_refresh:${version.id}`
          : `quote.flex_options_set:${version.id}`;
    const [seen] = await scope.tx
      .select({ id: events.id })
      .from(events)
      .where(and(eq(events.businessId, scope.businessId), eq(events.idempotencyKey, key)));
    if (seen) return false;
    const { settings } = await loadPricingSettings(scope);
    const inherited = flexDaysOf(version.flexOptions) ?? {};
    const filtered: FlexDays = {};
    if (retainInherited)
      for (const [tier, offered] of Object.entries(inherited)) {
        const available = input.days[tier as keyof FlexDays] ?? [];
        filtered[tier as keyof FlexDays] = (offered ?? []).flatMap((day) => {
          const verified = available.find((candidate) => candidate.date === day.date);
          return verified ? [{ ...day, slot: verified.slot }] : [];
        });
      }
    // A date already priced keeps its band and its handyman together, so a renewal checks that
    // handyman's diary, never the replacement the planner now prefers for the date.
    const storedOptions = flexOptionsOf(version.flexOptions);
    const pinned: FlexDays = {};
    for (const [tier, offered] of Object.entries(input.days)) {
      const was = storedOptions?.tiers.find((t) => t.tier === tier)?.pricedHandymen;
      pinned[tier as keyof FlexDays] = (offered ?? []).map((day) =>
        was?.[day.date] ? { ...day, handyman: was[day.date] } : day,
      );
    }
    const lone = await loneVisitForVersion(scope, version);
    const days = withLoneVisit(
      retainInherited
        ? filtered
        : await fittingFlexDays(
            scope,
            pinned,
            input.pricedFor,
            await diaryMinutes(scope, input.minutes, [...version.lines, ...version.alternatives]),
            now,
          ),
      lone,
    );
    const tiers = flexConfigForPricing(await loadFlexConfig(scope), version.pricing);
    const stored = flexOptionsOf(version.flexOptions) ? (version.flexOptions as FlexOptions) : null;
    const held = flexOptionsOf(stored);
    const options = stored
      ? {
          ...stored,
          tiers: stored.tiers.map((option) => {
            const was = held?.tiers.find((t) => t.tier === option.tier);
            // Pick a Day's bands: a date priced before keeps its band, a new one is priced by its route.
            const tierDays = bandedDays(was?.routeBands, days[option.tier] ?? [], was?.pricedBands);
            return {
              ...option,
              days: tierDays,
              ...(was?.routeBands ? { pricedBands: pricedBands(was.pricedBands, tierDays) } : {}),
              ...pricedHandymenFor(was?.pricedHandymen, tierDays),
            };
          }),
        }
      : flexOptionsFor(
          tiers.config,
          { finalPricePence: version.totalPence, totalMaterialsWithMarginPence: version.materialsPence },
          settings.depositPercent,
          days,
          'labour',
        );
    const economics = await checkStoredEconomics(scope, version, options, !stored);
    if (mode === 'renew' && JSON.stringify(options) === JSON.stringify(stored)) return false;
    await scope.tx
      .update(quoteVersions)
      .set({
        flexOptions: options,
        pricing: pricingWithDateTiers(
          { ...(version.pricing as Record<string, unknown>), economics },
          options,
          tiers,
          version.lines.length,
        ),
      })
      .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, version.id)));
    await appendEvent(scope, {
      type: 'quote.flex_options_set',
      actor: QUOTE_AGENT,
      subjectId: version.id,
      payload: { quoteId: version.quoteId, versionNo: version.versionNo },
      idempotencyKey: key,
      occurredAt: now,
      jobId: version.jobId,
    });
    return true;
  });
}

export async function setQuoteFlexDays(
  db: Database,
  context: BusinessContext,
  input: { versionId: string; pricedFor: string; minutes: number; days: FlexDays },
  now: Date = new Date(),
): Promise<boolean> {
  return writeQuoteFlexDays(db, context, input, now);
}

export async function retainQuoteFlexDays(
  db: Database,
  context: BusinessContext,
  input: { versionId: string; pricedFor: string; minutes: number; days: FlexDays },
  now: Date = new Date(),
): Promise<boolean> {
  return writeQuoteFlexDays(db, context, input, now, 'retain');
}

/** Replace a sent quote's suggested days with fresh ones, each still one his diary takes. */
export async function renewQuoteFlexDays(
  db: Database,
  context: BusinessContext,
  input: { versionId: string; pricedFor: string; minutes: number; days: FlexDays },
  now: Date = new Date(),
): Promise<boolean> {
  return writeQuoteFlexDays(db, context, input, now, 'renew');
}

function pricingWithDateTiers(
  pricing: Record<string, unknown>,
  options: FlexOptions | null,
  tiers: ReturnType<typeof flexConfigForPricing>,
  lineCount: number,
): Record<string, unknown> {
  if (!Array.isArray(pricing.factors)) return pricing;
  const read = options ? flexOptionsOf(options)! : null;
  const settingsVersion = `date_tier:${settingsVersionOf(tiers.config)}`;
  const priority = read ? priorityTierEntry(read, settingsVersion) : null;
  const route = read ? dateRouteEntry(read, settingsVersion) : null;
  const zeros = Array<number>(lineCount).fill(0);
  return {
    ...pricing,
    factors: [
      ...(pricing.factors as Array<{ name?: unknown }>).filter(
        (factor) =>
          factor.name !== 'date_tier' && factor.name !== 'priority_tier' && factor.name !== 'date_route',
      ),
      ...(read ? [{ ...dateTierEntry(read, tiers, settingsVersion), perLinePence: zeros }] : []),
      ...(priority ? [{ ...priority, perLinePence: zeros }] : []),
      ...(route ? [{ ...route, perLinePence: zeros }] : []),
    ],
  };
}

function pricingWithAdjustments(
  pricing: Record<string, unknown>,
  basis: PriceFactorBasis,
): Record<string, unknown> {
  const replayed = replayPriceFactors(basis);
  const existing = (pricing.factors ?? []) as Array<{ name: string; settingsVersion: string }>;
  return {
    ...pricing,
    factorBasis: basis,
    factors: replayed.entries.map((entry) => ({
      ...entry,
      settingsVersion:
        existing.find((old) => old.name === entry.name)?.settingsVersion ?? `${entry.name}:v${entry.version}`,
    })),
  };
}

function recoverDraftDiscount(
  context: EconomicsContext,
  totals: PricedTotals,
  lines: EconomicsLine[],
  pricing: Record<string, unknown>,
  versionId: string,
  terms: PaymentTerms,
) {
  const check = () =>
    contributionBasis(context, {
      costLines: lines,
      chargedLines: economicsLinesAtTotal(lines, totals.finalPricePence),
      terms,
      paymentOption: 'deposit_then_balance',
    });
  if (check().passed || totals.guardrails.returningCapTriggered || totals.batchDiscount.savingsPence <= 0)
    return;
  const standard =
    totals.subtotalPence +
    totals.totalMaterialsWithMarginPence +
    (totals.priceBuckets?.totalBucketsPence ?? 0);
  const recovery = Math.max(
    0,
    Math.min(totals.batchDiscount.savingsPence, standard - totals.finalPricePence),
  );
  if (!recovery) return;
  totals.finalPricePence += recovery;
  const typed = typedLineKeys(
    (totals as Partial<RateCardTotals>).factorBasis ?? (pricing.factorBasis as PriceFactorBasis | undefined),
  );
  const changes = foldDeltaIntoLines(
    recovery,
    totals.lineItems.map((line) => (typed.has(line.lineId) ? 0 : line.guardedPricePence)),
  );
  lines.forEach((line, i) => {
    line.adjustmentPence += changes[i]!;
  });
  if (!check().passed) {
    totals.finalPricePence -= recovery;
    lines.forEach((line, i) => {
      line.adjustmentPence -= changes[i]!;
    });
    return;
  }
  totals.lineItems.forEach((line, i) => {
    line.adjustmentPence += changes[i]!;
  });
  totals.batchDiscount.savingsPence -= recovery;
  totals.batchDiscount.applied = totals.batchDiscount.savingsPence > 0;
  if (!totals.batchDiscount.applied) totals.batchDiscount.discountPercent = 0;
  totals.guardrails.adjustedPricePence = totals.finalPricePence;
  totals.guardrails.adjustments.push('Discount limited by the contribution floor');
  const basis =
    (totals as Partial<RateCardTotals>).factorBasis ?? (pricing.factorBasis as PriceFactorBasis | undefined);
  if (basis) {
    pricing.factorBasis = {
      ...basis,
      adjustments: [
        ...(basis.adjustments ?? []),
        ...totals.lineItems.map((line, i) => ({
          name: 'economics_discount_limit' as const,
          version: 1,
          priorVersionId: versionId,
          lineKey: line.lineId,
          amountPence: changes[i]!,
        })),
      ],
    };
    if ('factorBasis' in totals)
      (totals as RateCardTotals).factorBasis = pricing.factorBasis as PriceFactorBasis;
  }
  pricing.batchDiscountPercent = totals.batchDiscount.discountPercent;
}

/** The lines whose price a person typed: no discount was taken off them, so none is given back. */
const typedLineKeys = (basis: PriceFactorBasis | undefined): Set<string> =>
  new Set(basis?.lines.filter((line) => line.typedPricePence != null).map((line) => line.key));

/** The contribution floor on the version as it stands, and on every either-or pick it offers. */
async function checkStoredEconomics(
  scope: BusinessScope,
  version: QuoteVersionView,
  options = flexOptionsOf(version.flexOptions),
  fresh = false,
  finalShare?: number,
) {
  const economics = await checkCountedEconomics(scope, version, options, fresh, finalShare);
  const failed = await failedPick(scope, { ...version, flexOptions: options }, finalShare);
  if (failed) {
    if (!economics.grandfathered) throw failed;
    await raiseQuoteEconomics(scope, failed);
  }
  return economics;
}

/**
 * The first either-or option that would fail the contribution floor if the customer kept it, with the
 * discounts the quote shows for it: nothing is taken off the offer to make a pick pass.
 */
async function failedPick(
  scope: BusinessScope,
  version: QuoteVersionView,
  finalShare?: number,
): Promise<QuoteEconomicsError | null> {
  for (const option of version.alternatives.filter((line) => line.status !== 'declined')) {
    const counted = version.lines.find((line) => line.eitherOr === option.eitherOr);
    const picked = counted && (await quoteAsPicked(scope, version, [counted.lineKey]));
    if (!picked) continue;
    try {
      // As a draft: a shortfall is reported here, not waved through as an issued price.
      const asWritten = { ...picked, status: 'draft' as const };
      await checkCountedEconomics(scope, asWritten, flexOptionsOf(picked.flexOptions), false, finalShare);
    } catch (error) {
      if (error instanceof QuoteEconomicsError) return error;
      throw error;
    }
  }
  return null;
}

async function checkCountedEconomics(
  scope: BusinessScope,
  version: QuoteVersionView,
  options: FlexOptions | null,
  fresh: boolean,
  finalShare?: number,
) {
  const { settings } = await loadPricingSettings(scope);
  const pricing = version.pricing as Record<string, unknown>;
  const share =
    finalShare ??
    (typeof pricing.handymanLabourSharePercent === 'number'
      ? pricing.handymanLabourSharePercent
      : settings.handymanLabourSharePercent);
  const grandfathered =
    !fresh &&
    (version.status === 'approved' ||
      version.status === 'offered' ||
      (pricing.economics as { grandfathered?: boolean } | null)?.grandfathered === true);
  const context = await loadEconomicsContext(
    scope,
    pricing,
    share,
    version.jobId,
    version.id,
    version.pricedFor,
    grandfathered,
  );
  const economics = await prepareEconomics(
    context,
    version.lines.filter((line) => line.status !== 'declined'),
    options,
    await quotePaymentTerms(scope, pricing),
    fresh,
  );
  const failed = economics.outcomes.find((basis) => !basis.passed);
  economics.grandfathered = grandfathered;
  if (failed) {
    const error = new QuoteEconomicsError(version.jobId, version.id, failed);
    if (!grandfathered) throw error;
    await raiseQuoteEconomics(scope, error);
  }
  return economics;
}

async function writeVersion(scope: BusinessScope, v: VersionToWrite): Promise<void> {
  const { tx, businessId } = scope;
  const { totals } = v;
  const { settings } = await loadPricingSettings(scope);
  // What changed against the version this one supersedes, and the date tiers it offers (WP5).
  const base = v.supersedesVersionId ? await loadQuoteVersion(scope, v.supersedesVersionId) : null;
  // A revision is unissued, as a draft is: nobody has approved it, and the customer has not seen it.
  const unissued = v.status === 'draft' || v.status === 'revision';
  const grandfathered =
    (!!v.pricing.imported && v.status === 'approved') ||
    (!!v.preservedLines?.length &&
      v.lines.every((line) => v.preservedLines!.some((old) => old.lineKey === line.facts.lineKey)));
  const economicsVersionId = unissued || v.status === 'held' || grandfathered ? v.id : v.supersedesVersionId;
  // A redraft supersedes its source before this writer runs. Its new draft is still unissued,
  // so discount recovery must not depend on the source retaining its old 'draft' status.
  if (!v.pricing.imported && (unissued || !base || base.status === 'draft') && !v.preservedLines?.length) {
    try {
      const context = await loadEconomicsContext(
        scope,
        v.pricing,
        v.handymanLabourSharePercent ?? settings.handymanLabourSharePercent,
        v.jobId,
        economicsVersionId,
        v.pricedFor ?? base?.pricedFor,
      );
      const costLines = v.lines.map(({ priced, facts }) => ({
        category: priced.category,
        minutes: facts.minutes,
        allowanceMinutes: facts.allowanceMinutes,
        materials: priced.materials,
        labourPence: priced.guardedPricePence,
        materialsPence: priced.materialsWithMarginPence,
        adjustmentPence: priced.adjustmentPence,
        vatRateBps: v.vatRateBps,
      }));
      const beforeDiscountLimit = totals.finalPricePence;
      recoverDraftDiscount(
        context,
        totals,
        costLines,
        v.pricing,
        v.id,
        await quotePaymentTerms(scope, v.pricing),
      );
      if (totals.finalPricePence !== beforeDiscountLimit) v.band = null;
      v.depositPence = depositFor(
        totals.finalPricePence,
        totals.totalMaterialsWithMarginPence,
        settings.depositPercent,
      );
    } catch (error) {
      if (!(error instanceof QuoteEconomicsError) || (!unissued && v.status !== 'held' && !grandfathered))
        throw error;
    }
  }
  const diff = base
    ? diffQuoteVersions(
        { versionNo: base.versionNo, totalPence: base.totalPence, lines: base.lines.map(diffableOf) },
        {
          versionNo: v.versionNo,
          totalPence: totals.finalPricePence,
          lines: v.lines.map(({ priced, facts }) =>
            diffableOf({
              lineKey: facts.lineKey,
              description: priced.description,
              minutes: facts.minutes,
              labourPence: priced.guardedPricePence,
              materialsPence: priced.materialsWithMarginPence,
              materials: priced.materials,
            }),
          ),
        },
      )
    : null;
  const pricedFor = v.pricedFor !== undefined ? v.pricedFor : (base?.pricedFor ?? null);
  const answeredOf = (lineKey: string) =>
    (v.preservedLines ?? base?.lines)?.find(
      (line) => line.lineKey === lineKey && (line.status === 'accepted' || line.status === 'declined'),
    );
  // An answered line keeps its mark. So does every line of extra work found on site, and the line he
  // adds takes none: its time is what the handyman sets.
  const marked = <L extends LineToWrite>(line: L): L => {
    const kept =
      answeredOf(line.facts.lineKey) ??
      (v.pricing.extraWork === true
        ? (base?.lines.find((old) => old.lineKey === line.facts.lineKey) ?? {
            requiresMaterialCollection: false,
          })
        : null);
    const requiresMaterialCollection = kept
      ? kept.requiresMaterialCollection
      : suppliesParts(line.priced.materials);
    return { ...line, priced: { ...line.priced, requiresMaterialCollection } };
  };
  const lines = v.lines.map(marked);
  const alternatives = (v.alternatives ?? []).map(marked);
  const tripLines = [
    ...lines.map(({ priced, facts }) => ({
      requiresMaterialCollection: priced.requiresMaterialCollection,
      status: answeredOf(facts.lineKey)?.status ?? 'proposed',
    })),
    ...alternatives.map(({ priced }) => ({
      requiresMaterialCollection: priced.requiresMaterialCollection,
      status: 'proposed',
    })),
  ];
  const pairOf = (lineKey: string) =>
    alternatives.find((option) => option.insteadOf === lineKey)?.eitherOr ?? null;
  const minutesOf = ({ facts }: LineToWrite, eitherOr: string | null) => ({
    minutes: facts.minutes,
    allowanceMinutes: facts.allowanceMinutes,
    eitherOr,
  });
  const minutes = longestPickMinutes(
    v.lines
      .filter(
        (line) =>
          !(v.preservedLines ?? base?.lines)?.some(
            (old) => old.lineKey === line.facts.lineKey && old.status === 'declined',
          ),
      )
      .map((line) => minutesOf(line, pairOf(line.facts.lineKey))),
    alternatives.map((option) => ({ ...minutesOf(option, option.eitherOr), status: 'proposed' as const })),
  );
  const reassigned = base && pricedFor !== base.pricedFor;
  const visitMinutes = await diaryMinutes(scope, minutes, tripLines);
  const changedDuration =
    base &&
    visitMinutes !==
      (await diaryMinutes(
        scope,
        longestPickMinutes(
          base.lines.filter((line) => line.status !== 'declined'),
          base.alternatives,
        ),
        [...base.lines, ...base.alternatives],
      ));
  const inherited = flexDaysOf(base?.flexOptions);
  const flexDays =
    v.flexDays !== undefined
      ? v.flexDays
      : reassigned
        ? {}
        : changedDuration && inherited
          ? await fittingFlexDays(scope, inherited, pricedFor, visitMinutes, v.at ?? new Date())
          : inherited;
  if (
    base?.flexOptions &&
    pricedFor &&
    !reassigned &&
    (changedDuration || (await pendingFlexRefresh(scope, base, 'quote.flex_refresh')))
  )
    await enqueueJob(scope, {
      type: 'quote.flex_refresh',
      payload: { versionId: v.id },
      dedupeKey: `quote.flex_refresh:${v.id}`,
    });
  if (base?.flexOptions && pricedFor && (reassigned || (await pendingFlexRefresh(scope, base))))
    await enqueueJob(scope, {
      type: 'quote.refresh_flex',
      payload: { versionId: v.id },
      dedupeKey: `quote.refresh_flex:${v.id}`,
    });
  const tiers = flexConfigForPricing(await loadFlexConfig(scope), v.pricing);
  let flexOptions = flexDays
    ? flexOptionsFor(
        tiers.config,
        totals,
        settings.depositPercent,
        flexDays,
        flexDiscountBasisOf(base?.flexOptions),
      )
    : null;
  if (grandfathered && base?.flexOptions && flexOptions) {
    const frozen = flexOptionsOf(base.flexOptions);
    if (frozen)
      flexOptions = {
        ...frozen,
        tiers: frozen.tiers.map((old) => ({
          ...old,
          days: flexOptions!.tiers.find((next) => next.tier === old.tier)?.days ?? [],
        })),
      };
  }
  if (flexOptions)
    assertCommercialEnvelope(
      v.pricing,
      flexOptions,
      await loadFlexConfig(scope),
      settings.depositPercent,
      flexDays ?? {},
    );
  const basis = PricingRecord.parse(v.pricing).factorBasis as PriceFactorBasis | undefined;
  const orderedPricing = basis
    ? pricingWithAdjustments(v.pricing, {
        ...basis,
        lineOrder: v.lines.map((line) => line.facts.lineKey),
      })
    : v.pricing;
  const economicLines = v.lines
    .map(({ priced, facts }): EconomicsLine => ({
      category: priced.category,
      minutes: facts.minutes,
      allowanceMinutes: facts.allowanceMinutes,
      labourPence: priced.guardedPricePence,
      materialsPence: priced.materialsWithMarginPence,
      adjustmentPence: priced.adjustmentPence,
      materials: priced.materials,
      flags: facts.flags,
      vatRateBps:
        v.preservedLines?.find((line) => line.lineKey === facts.lineKey)?.vatRateBps ?? v.vatRateBps,
      lineKey: facts.lineKey,
    }))
    .filter(
      (_, i) =>
        !v.preservedLines?.some(
          (old) => old.lineKey === v.lines[i]!.facts.lineKey && old.status === 'declined',
        ),
    );
  let economics: PreparedEconomics | null = null;
  try {
    const context = await loadEconomicsContext(
      scope,
      v.pricing,
      v.handymanLabourSharePercent ?? settings.handymanLabourSharePercent,
      v.jobId,
      economicsVersionId,
      v.pricedFor ?? base?.pricedFor,
      grandfathered,
    );
    economics = await prepareEconomics(
      context,
      economicLines,
      flexOptions,
      await quotePaymentTerms(scope, v.pricing),
      !grandfathered,
    );
    economics.grandfathered = grandfathered;
    totals.guardrails.marginCheckPassed = economics.outcomes.every((basis) => basis.passed);
    if (!totals.guardrails.marginCheckPassed) {
      const error = new QuoteEconomicsError(
        v.jobId,
        economicsVersionId,
        economics.outcomes.find((basis) => !basis.passed)!,
      );
      if (!unissued && v.status !== 'held' && !grandfathered) throw error;
      await raiseQuoteEconomics(scope, error);
    }
  } catch (error) {
    if (!(error instanceof QuoteEconomicsError) || (!unissued && v.status !== 'held' && !grandfathered))
      throw error;
    totals.guardrails.marginCheckPassed = false;
    await raiseQuoteEconomics(scope, error);
  }
  const pricing = {
    ...pricingWithDateTiers(orderedPricing, flexOptions, tiers, v.lines.length),
    economics,
    marginCheckPassed: totals.guardrails.marginCheckPassed,
  };
  await tx.insert(quoteVersions).values({
    id: v.id,
    businessId,
    quoteId: v.quoteId,
    versionNo: v.versionNo,
    status: v.status,
    supersedesVersionId: v.supersedesVersionId,
    scopeVersion: v.scopeVersion,
    createdBy: v.createdBy,
    ...(v.at ? { createdAt: v.at } : {}),
    approvedBy: v.approvedBy,
    approvedAt: v.approvedBy ? (v.at ?? new Date()) : null,
    envelopeCheck: v.envelope?.check ?? null,
    envelopeBreaches: v.envelope?.breaches ?? [],
    engineTotalPence: v.engineTotalPence,
    labourPence: totals.subtotalPence,
    batchDiscountPercent: totals.batchDiscount.discountPercent,
    discountPence: totals.batchDiscount.savingsPence,
    materialsPence: totals.totalMaterialsWithMarginPence,
    structuralPence: totals.priceBuckets?.totalBucketsPence ?? 0,
    totalPence: totals.finalPricePence,
    depositPence: v.depositPence,
    bandLowPence: v.band?.lowPence ?? null,
    bandHighPence: v.band?.highPence ?? null,
    pricing: {
      ...pricing,
      handymanLabourSharePercent: v.handymanLabourSharePercent ?? settings.handymanLabourSharePercent,
      // What an evening visit adds, frozen with the version whoever the customer is: only the
      // checkout decides whether it is charged.
      eveningFeePence: await loadEveningFeePence(scope),
      eveningPriorityFeePence: await loadEveningPriorityFeePence(scope),
    },
    messaging: v.messaging,
    openQuestions: v.openQuestions ?? (base?.openQuestions as unknown[] | undefined) ?? [],
    explanation: v.explanation !== undefined ? v.explanation : (base?.explanation ?? null),
    pricedFor: v.pricedFor !== undefined ? v.pricedFor : (base?.pricedFor ?? null),
    flexOptions,
    diff,
  });
  const about = { jobId: v.jobId, ...(v.at ? { occurredAt: v.at } : {}) };
  const summary = { quoteId: v.quoteId, versionNo: v.versionNo, totalPence: totals.finalPricePence };
  // A job with a quote goes to the handymen's Feed, once, apart from this write (orchestration feed.ts).
  if (!v.unposted)
    await enqueueJob(scope, {
      type: 'feed.post_job',
      payload: { jobId: v.jobId },
      dedupeKey: `feed.post_job:quoted:${v.jobId}`,
    });
  if (unissued) {
    await appendEvent(scope, {
      type: 'quote.version_drafted',
      actor: v.createdBy,
      subjectId: v.id,
      payload: { ...summary, depositPence: v.depositPence },
      idempotencyKey: v.idempotencyKey,
      ...about,
    });
  } else if (v.status === 'approved') {
    await appendEvent(scope, {
      type: 'quote.version_approved',
      actor: v.approvedBy ?? v.createdBy,
      subjectId: v.id,
      payload: { ...summary, depositPence: v.depositPence, envelope: v.envelope?.check ?? 'inside' },
      idempotencyKey: v.idempotencyKey,
      ...about,
    });
  } else if (v.status === 'offered') {
    // Extra work inside his time steps. Offered, not approved: the customer accepts it first.
    await appendEvent(scope, {
      type: 'quote.version_offered',
      actor: v.createdBy,
      subjectId: v.id,
      payload: { ...summary, depositPence: v.depositPence },
      idempotencyKey: v.idempotencyKey,
      ...about,
    });
  } else {
    await appendEvent(scope, {
      type: 'quote.version_held',
      actor: v.createdBy,
      subjectId: v.id,
      payload: {
        ...summary,
        breaches: breachKinds(v.envelope),
        ...(!totals.guardrails.marginCheckPassed ? { economicsFailed: true as const } : {}),
        ...(v.pricing.foundWork === true ? { foundWork: true as const } : {}),
      },
      idempotencyKey: v.idempotencyKey,
      ...about,
    });
  }

  // Each option sits straight after the line it would replace, so it takes that place if picked.
  const rows = lines.flatMap((line) => {
    const option = alternatives.find((other) => other.insteadOf === line.facts.lineKey);
    return [
      { ...line, eitherOr: option?.eitherOr ?? null, spare: false },
      ...(option ? [{ ...option, spare: true }] : []),
    ];
  });
  for (const [position, { priced, facts, eitherOr, spare }] of rows.entries()) {
    const preserved = answeredOf(facts.lineKey);
    const lineId = randomUUID();
    await tx.insert(quoteLines).values({
      id: lineId,
      businessId,
      quoteVersionId: v.id,
      position,
      lineKey: facts.lineKey,
      eitherOr,
      spare,
      // A line of a version someone stood behind is his; a draft's or a held version's waits (WP5).
      status:
        (v.status === 'approved' || v.status === 'offered') && v.approvedBy !== agentActor('sku-auto-send')
          ? 'approved_by_handyman'
          : 'proposed',
      description: priced.description,
      category: priced.category,
      priceBasis: priced.priceBasis,
      skuId: facts.skuId,
      unitCount: facts.unitCount,
      selectedTier: facts.selectedTier,
      fixedTier: priced.fixedTier,
      minutes: facts.minutes,
      aiMinutes: facts.aiMinutes,
      minutesLow: facts.minutesLow,
      minutesHigh: facts.minutesHigh,
      allowanceMinutes: facts.allowanceMinutes,
      timeSource: facts.timeSource,
      confidence: facts.confidence,
      checkThis: facts.checkThis,
      checkReason: facts.checkReason,
      flags: facts.flags,
      assumptions: facts.assumptions,
      notIncluded: facts.notIncluded,
      scopeSteps: facts.scopeSteps ?? [],
      subcategories: facts.subcategories ?? [],
      unresolved: facts.unresolved,
      requiresMaterialCollection: priced.requiresMaterialCollection,
      referencePence: priced.referencePricePence,
      suggestedPence: priced.suggestedPricePence,
      aiLabourPence: facts.aiLabourPence,
      labourPence: priced.guardedPricePence,
      floorPence: priced.floorPence,
      ceilingPence: priced.ceilingPence,
      materialsCostPence: priced.materialsCostPence,
      materialsPence: priced.materialsWithMarginPence,
      adjustmentPence: priced.adjustmentPence,
      vatRateBps: preserved?.vatRateBps ?? v.vatRateBps,
      ...(preserved ? { status: preserved.status, vatRateBps: preserved.vatRateBps } : {}),
    });
    await appendEvent(scope, {
      type: 'quote.line_priced',
      actor: v.createdBy,
      subjectId: lineId,
      payload: {
        quoteVersionId: v.id,
        position,
        category: priced.category,
        minutes: facts.minutes,
        labourPence: priced.guardedPricePence,
        materialsPence: priced.materialsWithMarginPence,
        floorPence: priced.floorPence,
        ceilingPence: priced.ceilingPence,
        vatRateBps: preserved?.vatRateBps ?? v.vatRateBps,
      },
      idempotencyKey: `quote.line_priced:${lineId}`,
      ...about,
    });
    for (const material of priced.materials) {
      const receipt = material.receiptDocumentId ?? null;
      await insertLineMaterial(scope, { lineId, material, actor: v.createdBy, about });
      // A receipt is flagged once the version can reach the customer. A held version waits.
      if (receipt && (v.status === 'approved' || v.status === 'offered')) {
        await raiseReceiptToCheck(scope, {
          jobId: v.jobId,
          documentId: receipt,
          by: v.createdBy,
        });
      }
    }
  }
  if (alternatives.length) {
    const written = (await loadQuoteVersion(scope, v.id))!;
    const failed = await failedPick(scope, written);
    if (failed) {
      if (v.status !== 'draft' && v.status !== 'held' && !grandfathered) throw failed;
      totals.guardrails.marginCheckPassed = false;
      await raiseQuoteEconomics(scope, failed);
      await tx
        .update(quoteVersions)
        .set({ pricing: { ...(written.pricing as Record<string, unknown>), marginCheckPassed: false } })
        .where(and(eq(quoteVersions.businessId, businessId), eq(quoteVersions.id, v.id)));
    }
  }
  if (totals.guardrails.marginCheckPassed) await clearQuoteEconomics(scope, v.jobId, v.id, v.createdBy);
  // After the lines and their materials exist: his pay is worked out from the whole approved version.
  if (v.status === 'approved')
    await reviseAgreedPay(scope, {
      jobId: v.jobId,
      quoteVersionId: v.id,
      by: v.approvedBy ?? v.createdBy,
      at: v.at ?? new Date(),
      firstOnly: true,
    });
}

/**
 * A version approved where it stands (by the handyman as drafted, or by the operator from his queue):
 * each line still proposed is now the handyman's, with its event (WP5, the per-line status).
 */
async function markLinesApproved(scope: BusinessScope, versionId: string, by: Actor, jobId: string) {
  const moved = await scope.tx
    .update(quoteLines)
    .set({ status: 'approved_by_handyman' })
    .where(
      and(
        eq(quoteLines.businessId, scope.businessId),
        eq(quoteLines.quoteVersionId, versionId),
        eq(quoteLines.status, 'proposed'),
      ),
    )
    .returning({ id: quoteLines.id });
  for (const line of moved) {
    await appendEvent(scope, {
      type: 'quote.line_status_set',
      actor: by,
      subjectId: line.id,
      payload: { quoteVersionId: versionId, from: 'proposed', to: 'approved_by_handyman' },
      idempotencyKey: `quote.line_status_set:${line.id}:approved_by_handyman`,
      jobId,
    });
  }
}

const breachKinds = (envelope: EnvelopeResult | null): EnvelopeBreachKind[] => [
  ...new Set((envelope?.breaches ?? []).map((b) => b.kind)),
];

interface VersionRef {
  id: string;
  quoteId: string;
  versionNo: number;
  status: string;
}

/**
 * Extra work still waiting on this version is closed with it: `withdrawn` when the version was
 * replaced or the job finished, `declined` when the operator refused it.
 */
async function closeExtraWorkOf(
  scope: BusinessScope,
  versionId: string,
  status: 'withdrawn' | 'declined',
  by: { actor: Actor; jobId: string },
) {
  const closed = await scope.tx
    .update(extraWork)
    .set({ status })
    .where(
      and(
        eq(extraWork.businessId, scope.businessId),
        eq(extraWork.quoteVersionId, versionId),
        inArray(extraWork.status, ['checking', 'proposed', 'held']),
      ),
    )
    .returning({ id: extraWork.id });
  for (const row of closed) {
    await appendEvent(scope, {
      type: status === 'declined' ? 'extra.work_declined' : 'extra.work_withdrawn',
      actor: by.actor,
      subjectId: row.id,
      payload: { quoteVersionId: versionId },
      idempotencyKey: `extra.work_${status}:${row.id}`,
      jobId: by.jobId,
    });
    await resolveException(scope, {
      key: exceptionKey.foundWork(row.id),
      resolution: status === 'declined' ? 'declined' : 'cleared',
      by: by.actor,
    });
  }
}

async function supersede(
  scope: BusinessScope,
  version: VersionRef,
  by: { versionId: string; actor: Actor; jobId: string; at?: Date; acceptedByCustomer?: boolean },
) {
  await clearQuoteEconomics(scope, by.jobId, version.id, by.actor);
  // A held price that is replaced is no longer the one to check. Read before its status changes.
  // Here and not in `writeVersion`: a redraft replaces a draft without naming it as its source.
  const replaced = await loadQuoteVersion(scope, version.id);
  if (replaced && awaitsRelease(replaced)) await clearReview(scope, by.jobId, by.actor, 'cleared');
  // The wait a customer was told about ends with the version it was told about.
  await resolveException(scope, {
    key: exceptionKey.quoteWait(by.jobId),
    resolution: 'cleared',
    by: by.actor,
    at: by.at,
  });
  await scope.tx
    .update(quoteVersions)
    .set({ status: 'superseded' })
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, version.id)));
  await appendEvent(scope, {
    type: 'quote.version_superseded',
    actor: by.actor,
    subjectId: version.id,
    payload: { quoteId: version.quoteId, versionNo: version.versionNo, supersededByVersionId: by.versionId },
    idempotencyKey: `quote.version_superseded:${version.id}`,
    jobId: by.jobId,
  });
  await closeExtraWorkOf(scope, version.id, 'withdrawn', by);
  // A customer part way through paying the old price is stopped: that price no longer stands.
  await closeCheckoutsOfVersion(scope, { quoteVersionId: version.id, by: by.actor }, by.at);
  // A checkout already paid for this version keeps that price. Ben settles the difference, unless
  // the customer accepted the new version themselves: the balance at completion collects it.
  if (!by.acceptedByCustomer) await noteReplacedPaidVersion(scope, version.id, by.actor, by.at);
  // A held version that a later one replaces leaves Ben's queue.
  if (version.status === 'held')
    await resolveException(scope, {
      key: exceptionKey.outsideGuardrails(version.id),
      resolution: 'cleared',
      by: by.actor,
      at: by.at,
    });
}

/** The handyman who holds the job, when someone does. */
async function liveLeadPartyId(scope: BusinessScope, jobId: string): Promise<string | null> {
  const [lead] = await scope.tx
    .select({ contractorPartyId: assignments.contractorPartyId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  return lead?.contractorPartyId ?? null;
}

/**
 * The quote's live versions: the one that stands (draft or approved), one waiting for the operator,
 * one extra-work offer waiting for the customer, and one revision waiting for the handyman beside the
 * approved version.
 */
async function liveVersions(scope: BusinessScope, quoteId: string) {
  const rows = await scope.tx
    .select({
      id: quoteVersions.id,
      quoteId: quoteVersions.quoteId,
      versionNo: quoteVersions.versionNo,
      status: quoteVersions.status,
      approvedBy: quoteVersions.approvedBy,
    })
    .from(quoteVersions)
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quoteVersions.quoteId, quoteId),
        inArray(quoteVersions.status, ['draft', 'offered', 'approved', 'held', 'revision']),
      ),
    );
  return {
    current: rows.find((r) => r.status === 'draft' || r.status === 'approved') ?? null,
    held: rows.find((r) => r.status === 'held') ?? null,
    offered: rows.find((r) => r.status === 'offered') ?? null,
    revision: rows.find((r) => r.status === 'revision') ?? null,
  };
}

async function nextVersionNo(scope: BusinessScope, quoteId: string): Promise<number> {
  const [row] = await scope.tx
    .select({ last: max(quoteVersions.versionNo) })
    .from(quoteVersions)
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.quoteId, quoteId)));
  return (row?.last ?? 0) + 1;
}

/** The VAT rate a line is priced under today: the standard rate when the business is registered, none when it is not. */
async function vatRateFor(scope: BusinessScope, settings: PricingSettings): Promise<number> {
  const [business] = await scope.tx
    .select({ vatRegistered: businesses.vatRegistered })
    .from(businesses)
    .where(eq(businesses.id, scope.businessId));
  return business?.vatRegistered ? settings.vatStandardRateBps : 0;
}

// ---------------------------------------------------------------- the engine's draft

export interface DraftQuoteInput {
  expectedScopeVersion?: number;
  jobId: string;
  /** What the estimator measured. It carries no price. */
  estimate: QuoteEstimate;
  signals?: Partial<ContextualSignals>;
  customerContext?: string;
  visitCount?: number;
  travelDistanceMiles?: number;
  scheduledDate?: Date | string | null;
}

export interface DraftQuoteDeps {
  assertCurrent?: (scope: BusinessScope) => Promise<void>;
  llm: ModelClient;
  retryDelayMs?: number;
}

const draftKey = (jobId: string, scopeVersion: number) => `quote.draft:${jobId}:scope:${scopeVersion}`;

function draftLines(priced: PricedEstimate, estimate: QuoteEstimate): LineToWrite[] {
  return priced.lines.map((suggestion) => {
    const line = suggestion.priced;
    const measured = estimate.lines.find((l) => l.lineId === suggestion.lineId);
    const unmeasured = suggestion.basis.timeSource === 'fallback';
    return {
      priced: line,
      facts: {
        lineKey: suggestion.lineId,
        skuId: line.sku?.id ?? null,
        unitCount: line.sku?.unitCount ?? null,
        selectedTier: line.sku?.selectedTier ?? null,
        minutes: suggestion.basis.minutes,
        // A line the estimator could not measure has no AI time: its minutes are a placeholder.
        aiMinutes: unmeasured ? null : suggestion.basis.minutes,
        minutesLow: unmeasured ? null : suggestion.basis.minutesLow,
        minutesHigh: unmeasured ? null : suggestion.basis.minutesHigh,
        allowanceMinutes: suggestion.basis.allowanceMinutes,
        timeSource: suggestion.basis.timeSource,
        confidence: suggestion.basis.confidence,
        // A line the coverage belt added was not in the intake's own list, so the handyman checks it.
        checkThis: suggestion.checkThis || measured?.addedFromThread === true || !!measured?.reviewNote,
        checkReason:
          [
            suggestion.reason,
            measured?.reviewNote,
            measured?.addedFromThread ? 'added from the thread, check first' : null,
          ]
            .filter((part): part is string => !!part)
            .join('; ') || null,
        flags: (measured?.flags ?? []).filter((flag) => flag !== IMPORTED_FLAG),
        subcategories: measured?.subcategories ?? [],
        assumptions: measured?.assumptions ?? [],
        notIncluded: measured?.notIncluded ?? [],
        unresolved: measured?.unresolved ?? null,
        // Only a line the model priced by its description moves with its time at the rate it was priced at.
        aiLabourPence: line.priceBasis === 'model' ? line.guardedPricePence : null,
      },
    };
  });
}

/**
 * Price an estimate with the engine and store the result as the job's draft quote, for the
 * assigned handyman to approve or edit. One draft per scope of a job: asked again for the same
 * scope it returns the draft it made and prices nothing. A draft for a new scope supersedes what
 * stood before it.
 *
 * The model is called between two transactions, never inside one.
 */
export async function draftQuote(
  db: Database,
  context: BusinessContext,
  input: DraftQuoteInput,
  deps: DraftQuoteDeps,
): Promise<DraftedQuote> {
  if (!isUuid(input.jobId)) throw new JobNotFoundError(input.jobId);
  const before = await withBusiness(db, context, async (scope) => {
    const found = await findEngineDraft(scope, input.jobId);
    if (!found) throw new JobNotFoundError(input.jobId);
    if (input.expectedScopeVersion != null && input.expectedScopeVersion !== found.scopeVersion)
      throw new StaleQuoteScopeError(input.jobId);
    if (found.existing) return { existing: found.existing, scopeVersion: found.scopeVersion };
    await deps.assertCurrent?.(scope);
    const { settings } = await loadPricingSettings(scope);
    return {
      existing: null,
      scopeVersion: found.scopeVersion,
      settings,
      skuLookup: await loadSkuLookup(scope),
    };
  });
  if (before.existing) return before.existing;

  const priced = await priceEstimate(input, {
    settings: before.settings,
    skuLookup: before.skuLookup,
    llm: deps.llm,
    retryDelayMs: deps.retryDelayMs,
  });

  return withQuoteEconomics(db, context, async (scope) => {
    await deps.assertCurrent?.(scope);
    return storeEngineDraft(
      scope,
      { ...input, expectedScopeVersion: before.scopeVersion },
      priced,
      before.settings,
    );
  });
}

/**
 * Install words a draft kept under earlier approved claims over the version's own, for fixtures of a
 * stored version.
 */
export async function setTestQuoteMessaging(
  scope: BusinessScope,
  versionId: string,
  words: Partial<QuoteMessaging>,
): Promise<void> {
  refuseProductionHost('setting synthetic quote words');
  const version = await loadQuoteVersion(scope, versionId);
  if (!version) throw new QuoteVersionNotFoundError(versionId);
  await scope.tx
    .update(quoteVersions)
    .set({ messaging: { ...(version.messaging as Partial<QuoteMessaging> | null), ...words } })
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, version.id)));
  await appendEvent(scope, {
    type: 'quote.version_drafted',
    actor: 'system:test',
    subjectId: version.id,
    payload: {
      quoteId: version.quoteId,
      versionNo: version.versionNo,
      totalPence: version.totalPence,
      depositPence: version.depositPence,
    },
    idempotencyKey: `test-messaging:${version.id}`,
  });
}

/** Test fixture only: the date tiers a version offers, as the writer stores them (`flex_options`). */
export async function setTestFlexOptions(
  scope: BusinessScope,
  versionId: string,
  flexOptions: unknown,
): Promise<void> {
  refuseProductionHost('setting synthetic flex options');
  const version = await loadQuoteVersion(scope, versionId);
  if (!version) throw new QuoteVersionNotFoundError(versionId);
  await scope.tx
    .update(quoteVersions)
    .set({ flexOptions })
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, version.id)));
  await appendEvent(scope, {
    type: 'quote.version_drafted',
    actor: 'system:test',
    subjectId: version.id,
    payload: {
      quoteId: version.quoteId,
      versionNo: version.versionNo,
      totalPence: version.totalPence,
      depositPence: version.depositPence,
    },
    idempotencyKey: `test:flex-options:${version.id}:${randomUUID()}`,
    jobId: version.jobId,
  });
}

/** Install an invented historical pricing snapshot for charge-boundary regression fixtures. */
export async function setTestQuotePricing(
  scope: BusinessScope,
  versionId: string,
  pricing: QuoteVersionView['pricing'],
  amounts: { id: string; labourPence: number; materialsPence: number; adjustmentPence: number },
): Promise<void> {
  refuseProductionHost('setting synthetic quote pricing');
  const version = await loadQuoteVersion(scope, versionId);
  if (!version) throw new QuoteVersionNotFoundError(versionId);
  const stored = version.lines.find((line) => line.id === amounts.id);
  if (!stored) throw new QuoteLinesFixedError(versionId, 'the quote has no such line');
  const line = { ...stored, ...amounts };
  await scope.tx
    .update(quoteVersions)
    .set({ pricing: pricing })
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, version.id)));
  await appendEvent(scope, {
    type: 'quote.version_drafted',
    actor: 'system:test',
    subjectId: version.id,
    payload: {
      quoteId: version.quoteId,
      versionNo: version.versionNo,
      totalPence: version.totalPence,
      depositPence: version.depositPence,
    },
    idempotencyKey: `structural-envelope:${version.id}`,
  });
  await scope.tx
    .update(quoteLines)
    .set({
      labourPence: line.labourPence,
      materialsPence: line.materialsPence,
      adjustmentPence: line.adjustmentPence,
    })
    .where(and(eq(quoteLines.businessId, scope.businessId), eq(quoteLines.id, line.id)));
  await appendEvent(scope, {
    type: 'quote.line_priced',
    actor: 'system:test',
    subjectId: line.id,
    payload: {
      quoteVersionId: version.id,
      position: line.position,
      category: line.category,
      minutes: line.minutes,
      labourPence: line.labourPence,
      materialsPence: line.materialsPence,
      floorPence: null,
      ceilingPence: null,
      vatRateBps: line.vatRateBps,
    },
    idempotencyKey: `structural-envelope:${line.id}`,
  });
}

/** Synthetic fixture entry point; production must use draftQuote's transactions. */
export async function draftQuoteInTestScope(
  scope: BusinessScope,
  input: DraftQuoteInput,
  deps: DraftQuoteDeps,
  at?: Date,
): Promise<DraftedQuote> {
  refuseProductionHost('pricing a synthetic fixture');
  const { settings } = await loadPricingSettings(scope);
  const priced = await priceEstimate(input, {
    settings,
    skuLookup: await loadSkuLookup(scope),
    llm: deps.llm,
    retryDelayMs: deps.retryDelayMs,
  });
  return storeEngineDraft(scope, input, priced, settings, false, at);
}

async function storeEngineDraft(
  scope: BusinessScope,
  input: DraftQuoteInput,
  priced: PricedEstimate,
  settings: Awaited<ReturnType<typeof loadPricingSettings>>['settings'],
  notify = true,
  at?: Date,
): Promise<DraftedQuote> {
  await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)))
    .for('update');
  const found = await findEngineDraft(scope, input.jobId);
  if (!found) throw new JobNotFoundError(input.jobId);
  const { scopeVersion } = found;
  if (input.expectedScopeVersion != null && scopeVersion !== input.expectedScopeVersion)
    throw new StaleQuoteScopeError(input.jobId);
  if (found.existing) return found.existing;
  const versionId = randomUUID();
  let [quote] = await scope.tx
    .select({ id: quotes.id })
    .from(quotes)
    .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.jobId, input.jobId)));
  if (!quote) {
    quote = { id: randomUUID() };
    await scope.tx.insert(quotes).values({ id: quote.id, businessId: scope.businessId, jobId: input.jobId });
    await appendEvent(scope, {
      type: 'quote.opened',
      actor: PRICING_ENGINE,
      subjectId: quote.id,
      payload: { jobId: input.jobId },
      idempotencyKey: `quote.opened:${input.jobId}`,
      jobId: input.jobId,
    });
  }
  // A new scope replaces whatever stood for the old one, and a held version leaves Ben's queue.
  const live = await liveVersions(scope, quote.id);
  for (const version of [live.current, live.held]) {
    if (!version) continue;
    await supersede(scope, version, { versionId, actor: PRICING_ENGINE, jobId: input.jobId });
  }

  const versionNo = await nextVersionNo(scope, quote.id);
  const { result } = priced;
  await writeVersion(scope, {
    id: versionId,
    quoteId: quote.id,
    jobId: input.jobId,
    versionNo,
    status: 'draft',
    supersedesVersionId: null,
    scopeVersion,
    createdBy: PRICING_ENGINE,
    approvedBy: null,
    envelope: null,
    engineTotalPence: priced.totals.totalPence,
    totals: result,
    depositPence: priced.totals.depositPence,
    band: { lowPence: priced.totals.bandLowPence, highPence: priced.totals.bandHighPence },
    pricing: {
      signals: priced.signals,
      ...(input.visitCount != null ? { visitCount: input.visitCount } : {}),
      ...(input.travelDistanceMiles != null ? { travelDistanceMiles: input.travelDistanceMiles } : {}),
      ...(input.scheduledDate
        ? {
            scheduledDate:
              input.scheduledDate instanceof Date ? input.scheduledDate.toISOString() : input.scheduledDate,
          }
        : {}),
      allowance: priced.allowance,
      batchDiscountPercent: result.batchDiscount.discountPercent,
      batchDiscountReasoning: result.batchDiscount.reasoning,
      confidence: result.confidence,
      modelFallback: result.modelFallback,
      adjustments: result.guardrails.adjustments,
      reasoning: result.reasoning,
      ...(result.priceBuckets ? { priceBuckets: result.priceBuckets } : {}),
      estimate: {
        status: input.estimate.status,
        ...(input.estimate.error ? { error: input.estimate.error } : {}),
        confidence: input.estimate.confidence,
        accessNotes: input.estimate.job.accessNotes,
        // The model's own minutes, kept when history priced the line, so a later change can calibrate it.
        lines: input.estimate.lines.map((l) => ({
          lineKey: l.lineId,
          modelMinutes: l.modelMinutes,
          timeSource: l.timeSource,
        })),
        addedFromThread: input.estimate.lines.filter((l) => l.addedFromThread).map((l) => l.lineId),
      },
    },
    messaging: result.messaging,
    vatRateBps: await vatRateFor(scope, settings),
    lines: draftLines(priced, input.estimate),
    idempotencyKey: draftKey(input.jobId, scopeVersion),
    at,
  });
  if (notify) await priceDraft(scope, input.jobId, versionId);
  return { quoteId: quote.id, versionId, versionNo, created: true };
}

// ---------------------------------------------------------------- the quote agent's draft (WP5)

/** The quote agent: it drafts lines and the price writer prices them at the rate card. It never approves. */
export const QUOTE_AGENT: Actor = agentActor('quote-agent');

export interface AgentDraftLine {
  /** The line's identity across the quote's versions: the prior attempt's key for the same work. */
  lineKey: string;
  description: string;
  category: JobCategory;
  minutes: number;
  /** How many identical items the line's time covers; null or absent for a line that is not counted. */
  unitCount?: number | null;
  /** Of `minutes`, a TV mount's time on its extras, charged on top of its category's minimum. */
  extraMinutes?: number;
  /**
   * Price-list items, cited as `sku:<code>`. An item not on the list is refused. One the customer
   * supplies stays on the line and is charged at nothing.
   */
  materials: Array<{ ref: string; quantity: number; customerSupplies?: boolean }>;
  /**
   * Parts the work needs that the price list does not hold: Handy AI's allowance for each, by name,
   * at an estimated trade cost. Charged at the mark-up like a price-list item and shown as an
   * estimate until the handyman confirms the real part.
   */
  allowances?: Array<{ name: string; quantity: number; unitCostPence: number; customerSupplies?: boolean }>;
  /** A material the line needs that has neither a price-list item nor an estimate: for a person to source. */
  unresolved?: string | null;
  /** The agent's confidence in the line's time and materials, 0 to 1. */
  confidence: number;
  reviewNote?: string | null;
  assumptions: string[];
  notIncluded?: string[];
  /** What the work is, in three to five short steps for the customer. */
  scopeSteps?: string[];
  /** The skills inside the category the work needs, from the closed list; empty is the whole category. */
  subcategories?: string[];
  /**
   * The line key of the draft's line this one is the other option of: the customer keeps one of the
   * two. This one is priced as it would be in that line's place and counted in no total until kept.
   */
  insteadOf?: string;
  /** A redraft's line whose work nothing said since changes: a price Ben typed on it stays (`bensLine`). */
  unchanged?: boolean;
}

export interface AgentDraftInput {
  expectedScopeVersion?: number;
  jobId: string;
  /** The handyman the draft is priced for: his rate card, else the business default. */
  pricedForPartyId: string | null;
  lines: AgentDraftLine[];
  openQuestions: Array<{ question: string; impact: 'high' | 'medium' | 'low'; field: string | null }>;
  explanation: string;
  /** The quote's headline and its one-line summary of the work, for the quote page. No figure in either. */
  headline?: { contextualHeadline: string; jobTopLine: string } | null;
  /** What the caller measured about the job for the price factors: visits, travel, collection, account. */
  pricingContext?: PricingContext;
  flexDays: FlexDays;
  /** The same when the same attempt is retried: a retry returns the version it wrote. */
  attemptKey: string;
  /**
   * A redraft supersedes the draft that stands and carries a diff against it; a first draft supersedes
   * nothing. A redraft from a version a person approved, or from the revision waiting beside it, is a
   * revision (`draftAgentQuote`).
   */
  sourceVersionId?: string;
  /**
   * The draft's questions reopened the scoping gate (WP4): it waits for the customer's answers, so
   * no handyman is offered it or asked to approve it. The redraft after the answers is.
   */
  awaitingAnswers?: boolean;
  /**
   * A restart of a stalled customer's draft: the draft is held for a person's check instead of going
   * out (`holdRestartedDraft`), so the customer is sent nothing until they press Send.
   */
  holdForRestart?: boolean;
  /**
   * Customer picks: the agent's verdict on whether the scope is confident enough to sell Handy's
   * price at once, and its reason for Ben. Absent or null leaves the job unjudged: guide range only.
   */
  scopeConfident?: boolean | null;
  scopeNote?: string | null;
  /** The job must be seen on site before it can be priced or done safely: the price is checked first. */
  surveyNeeded?: boolean;
  /**
   * A re-price after the customer changed the work on a quote she already has (the founder,
   * 24 Nov 2026): when the redraft charges exactly what Handy's standing price charges
   * (`sameCharge`), nothing is written, the standing version stays open with its price lock, and the
   * result says `unchanged`. Read for Handy's own price before acceptance, and for a first revision of
   * a version a person approved, compared with that version; any other standing version is
   * redrafted, or refused, as before.
   */
  keepIfUnchanged?: boolean;
  /**
   * The price-first test (HAO-846), recording only: each open question's other answer as a line that
   * would stand in place of the line it names (`insteadOf`). Each is priced the way an either-or option
   * is, under the same inputs, and written nowhere: it is no part of the quote.
   */
  testAlternatives?: AgentDraftLine[];
}

/**
 * Whether two versions charge the customer the same: the same number of lines and either-or options
 * in the same order, each with the same time, labour, materials charge and adjustment, the same materials (what, how
 * many, at what cost, and who supplies them), and the same total, materials total and deposit. The
 * wording of a line is not a charge: a redraft that only says the work differently changes nothing
 * she pays.
 */
export function sameCharge(standing: QuoteVersionView, redraft: QuoteVersionView): boolean {
  const materialsOf = (line: QuoteLineView) =>
    line.materials
      .map((m) =>
        [materialRefOf(m), m.quantity, m.unitCostPence, m.customerSupplies ? 'customer' : 'handy'].join('|'),
      )
      .sort()
      .join(';');
  const chargeOf = (line: QuoteLineView) =>
    [
      line.minutes,
      line.allowanceMinutes,
      line.labourPence,
      line.materialsPence,
      line.adjustmentPence,
      materialsOf(line),
    ].join('/');
  const sameLines = (was: readonly QuoteLineView[], now: readonly QuoteLineView[]) =>
    was.length === now.length && was.every((line, index) => chargeOf(line) === chargeOf(now[index]!));
  return (
    standing.totalPence === redraft.totalPence &&
    standing.depositPence === redraft.depositPence &&
    standing.materialsPence === redraft.materialsPence &&
    sameLines(standing.lines, redraft.lines) &&
    sameLines(standing.alternatives, redraft.alternatives)
  );
}

const agentLineFacts = (line: AgentDraftLine): Omit<LineFacts, 'aiLabourPence'> => ({
  lineKey: line.lineKey,
  skuId: null,
  unitCount: line.unitCount ?? null,
  selectedTier: null,
  minutes: line.minutes,
  // The agent's time is the estimate his steps are measured from.
  aiMinutes: line.minutes,
  minutesLow: null,
  minutesHigh: null,
  allowanceMinutes: 0,
  timeSource: 'model',
  confidence: confidenceOf(line.confidence),
  checkThis: line.confidence < 0.5 || !!line.reviewNote || !!line.unresolved,
  checkReason:
    [
      line.reviewNote,
      line.confidence < 0.5 ? 'the draft is unsure of this line' : null,
      line.unresolved ? 'a material on this line has no price' : null,
    ]
      .filter(Boolean)
      .join('; ') || null,
  flags: [],
  assumptions: line.assumptions,
  notIncluded: line.notIncluded ?? [],
  scopeSteps: line.scopeSteps ?? [],
  subcategories: line.subcategories ?? [],
  unresolved: line.unresolved?.trim().slice(0, 300) || null,
});

const agentLineToWrite = (line: AgentDraftLine, priced: PricedLine): LineToWrite => ({
  priced,
  facts: { ...agentLineFacts(line), aiLabourPence: priced.guardedPricePence },
});

/** A drafted line's materials: its price-list items, and Handy AI's allowance for each other part. */
async function draftMaterials(
  line: Pick<AgentDraftLine, 'description' | 'materials' | 'allowances'>,
  skuLookup: Awaited<ReturnType<typeof loadSkuLookup>>,
): Promise<PricedMaterial[]> {
  const materials: PricedMaterial[] = [];
  for (const m of line.materials) {
    const code = skuCodeOf(m.ref);
    const sku = code ? await skuLookup.material(code) : null;
    if (!sku) throw new QuoteEditRejectedError([`${m.ref} is not on the price list.`]);
    materials.push({
      skuId: sku.id,
      skuCode: sku.code,
      name: sku.name,
      quantity: Math.max(1, Math.round(m.quantity)),
      unitCostPence: sku.unitCostPence,
      ...(m.customerSupplies ? { customerSupplies: true } : {}),
    });
  }
  for (const allowance of line.allowances ?? []) {
    const name = allowance.name.trim().slice(0, 80);
    const unitCostPence = Math.round(allowance.unitCostPence);
    const supplied = !!allowance.customerSupplies;
    // An allowance with no cost would price a needed part at nothing: refused, never stored.
    if (!name || !Number.isInteger(unitCostPence) || (supplied ? unitCostPence < 0 : unitCostPence <= 0))
      throw new QuoteEditRejectedError([`An allowance on "${line.description}" has no estimated cost.`]);
    materials.push({
      skuId: null,
      skuCode: null,
      name,
      quantity: Math.min(500, Math.max(1, Math.round(allowance.quantity))),
      unitCostPence: supplied ? 0 : unitCostPence,
      estimate: true,
      ...(supplied ? { customerSupplies: true } : {}),
    });
  }
  return materials;
}

/** A found line, planned beside the lines that stand. It carries no price: the engine gives it one. */
const foundLine = (line: AgentDraftLine, materials: PricedMaterial[], byOperator: boolean): PlannedLine => ({
  reprice: {
    lineId: line.lineKey,
    description: line.description,
    category: line.category,
    timeEstimateMinutes: line.minutes,
    labour: { kind: 'reference' },
    materials,
    fixedTier: null,
  },
  facts: {
    ...agentLineFacts(line),
    aiLabourPence: null,
    ...(byOperator
      ? { timeSource: 'operator' as const, confidence: null, checkThis: false, checkReason: null }
      : {}),
  },
});

/** Thrown inside the redraft's savepoint to undo a redraft that charges what the standing version does. */
class StandingPriceKept extends Error {}

const confidenceOf = (score: number) => (score >= 0.8 ? 'high' : score >= 0.5 ? 'medium' : 'low');

/**
 * The version an attempt of the quote agent's draft already stored (`attemptKey`), or null. A retried
 * desk turn reads its earlier attempt's draft back through this rather than calling the agent again.
 */
export async function storedAgentDraft(
  scope: BusinessScope,
  input: { jobId: string; attemptKey: string },
): Promise<DraftedQuote | null> {
  const [found] = await scope.tx
    .select({ quoteId: quotes.id, versionId: quoteVersions.id, versionNo: quoteVersions.versionNo })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .innerJoin(
      events,
      and(eq(events.businessId, quoteVersions.businessId), eq(events.subjectId, quoteVersions.id)),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quotes.jobId, input.jobId),
        eq(events.idempotencyKey, `quote.agent_draft:${input.attemptKey}`),
      ),
    );
  return found ? { ...found, created: false } : null;
}

/** A drafted line with its parts priced, and the price a person typed for it. */
interface CardLine {
  line: AgentDraftLine & { typedPricePence?: number };
  materials: PricedMaterial[];
}

/**
 * Handy's price card as one job's draft is priced under it, read once. `price` reads and writes
 * nothing, so the one reading prices a draft and every trial of a typed price (`manualVersion`).
 */
async function cardPricer(
  scope: BusinessScope,
  input: {
    jobId: string;
    job: Parameters<typeof priceFactorInputsFor>[1]['job'];
    /** The keys of the lines the quote counts. */
    lineKeys: string[];
    /** The factor basis of the version being redrafted, where there is one. */
    priorBasis: PriceFactorBasis | undefined;
    pricedForPartyId: string | null;
    pricingContext?: PricingContext;
    flexDays: FlexDays;
    now: Date;
  },
) {
  const inheritedBasis = input.priorBasis?.inputs.commercial ? input.priorBasis : undefined;
  const { settings } = await loadPricingSettings(scope);
  // The customer's price is Handy's card; the handyman's own card is his pay (call C5a).
  const card = inheritedBasis?.card ?? (await loadPriceCard(scope));
  const payBasis = await payBasisFor(scope, input.pricedForPartyId);
  // The business's price factors, and what they read, kept on the version (`pricing.factors`).
  const { config: factorConfig, comparison } = inheritedBasis
    ? { config: inheritedBasis.config, comparison: inheritedBasis.inputs.commercial!.comparison }
    : await monitorCommercialPricing(scope, input.jobId, input.now);
  const read =
    inheritedBasis?.inputs ??
    (await priceFactorInputsFor(scope, {
      card,
      config: factorConfig,
      comparison,
      job: input.job,
      lineKeys: input.lineKeys,
      handyman: input.pricedForPartyId,
      ...(input.pricingContext ? { context: input.pricingContext } : {}),
      now: input.now,
    }));
  // A redraft keeps what the version it redrafts was priced at: the factor it carried, or none. The
  // setting, the cell's reading or the agent's centre may have moved since the quote was sent, and a
  // re-price where nothing changed must not move the customer's price.
  if (!inheritedBasis && input.priorBasis) {
    const kept = input.priorBasis.inputs.customerPrice;
    if (kept) read.customerPrice = kept;
    else delete read.customerPrice;
  }
  const neutralFlex = read.commercial?.neutralDateConfig ?? (await loadFlexConfig(scope));
  if (read.commercial && !inheritedBasis) {
    read.commercial.neutralDateConfig = neutralFlex;
    const optionConfig = await loadServiceOptionsConfig(scope);
    read.commercial.serviceOptions = Object.entries(optionConfig).flatMap(([option, rule]) =>
      rule.enabled
        ? [
            {
              option,
              label: rule.label,
              summary: rule.summary,
              fixedPence: rule.fixedPence,
              percentBps: rule.percentBps,
              minutes: rule.minutes,
            },
          ]
        : [],
    );
  }
  if (factorConfig.commercial?.enabled && card.areas.enabled)
    throw new QuoteEditRejectedError(['Commercial pricing requires the legacy area-rate hook to be off.']);

  const price = (lines: readonly CardLine[], testOptions: readonly CardLine[] = []) => {
    const counted = lines.filter(({ line }) => !line.insteadOf);
    const options = lines.filter(({ line }) => line.insteadOf);
    // The envelope search writes on its inputs, so every pricing starts from what was read.
    const factorInputs = structuredClone(read);
    const rateLineOf = ({ line, materials }: CardLine) => ({
      lineId: line.lineKey,
      description: line.description,
      category: line.category,
      minutes: line.minutes,
      ...(line.extraMinutes ? { extraMinutes: line.extraMinutes } : {}),
      // A typed price holds only while it covers the parts at this card, so labour is never negative.
      ...(line.typedPricePence != null &&
      line.typedPricePence >= lineMaterialsAtMarkup(materials, card.materialsMarkupBps)
        ? { typedPricePence: line.typedPricePence }
        : {}),
      materials,
    });
    const allRateLines = lines.map(rateLineOf);
    const countedKeys = new Set(counted.map(({ line }) => line.lineKey));
    const rateLines = allRateLines.filter((line) => countedKeys.has(line.lineId));
    // The commercial envelope is checked on one set of lines; a quote with a choice has several.
    if (options.length && factorInputs.commercial) factorInputs.commercial.fallbackReason = 'either_or';
    const propose = (scaleBps: number) => {
      if (factorInputs.commercial) factorInputs.commercial.envelopeScaleBps = scaleBps;
      const result = priceLinesAtPriceCard(rateLines, card, { config: factorConfig, inputs: factorInputs });
      const pricing = { factorBasis: result.factorBasis };
      const tierConfig = flexConfigForPricing(neutralFlex, pricing).config;
      // A draft may name no days at all.
      const days = input.flexDays ?? {};
      const candidate = flexOptionsFor(tierConfig, result, settings.depositPercent, days, 'labour');
      assertCommercialEnvelope(pricing, candidate, neutralFlex, settings.depositPercent, days);
      return result;
    };
    // Compute the advertised offer once. All causes share the envelope, including their effects on
    // date products and exact rounding. The largest safe coefficient is frozen on the draft.
    let totals: RateCardTotals;
    const maximumScale = inheritedBasis?.inputs.commercial?.envelopeScaleBps ?? 10000;
    try {
      totals = propose(maximumScale);
    } catch (error) {
      if (!(error instanceof CommercialEnvelopeError)) throw error;
      let low = 0;
      let high = maximumScale - 1;
      try {
        totals = propose(0);
      } catch (failure) {
        if (!(failure instanceof CommercialEnvelopeError) || !factorInputs.commercial) throw failure;
        factorInputs.commercial.fallbackReason = 'combined_envelope';
        totals = propose(0);
        high = -1;
      }
      while (low <= high) {
        const middle = Math.floor((low + high) / 2);
        try {
          const candidate = propose(middle);
          totals = candidate;
          low = middle + 1;
        } catch (failure) {
          if (!(failure instanceof CommercialEnvelopeError)) throw failure;
          high = middle - 1;
        }
      }
      // `propose` copies its inputs into the basis; never keep the last rejected trial.
      if (factorInputs.commercial && totals.factorBasis.inputs.commercial)
        factorInputs.commercial.envelopeScaleBps = totals.factorBasis.inputs.commercial.envelopeScaleBps;
    }
    // Each option is priced as the quote would be with it in its pair's place, under the same inputs.
    const alternatives = options.map(({ line: option }) => {
      const withOption = priceLinesAtPriceCard(
        rateLines.map((line) =>
          line.lineId === option.insteadOf
            ? allRateLines.find((other) => other.lineId === option.lineKey)!
            : line,
        ),
        card,
        { config: factorConfig, inputs: factorInputs },
      );
      return {
        option,
        priced: withOption.lineItems.find((line) => line.lineId === option.lineKey)!,
        basis: withOption.factorBasis.lines.find((line) => line.key === option.lineKey)!,
      };
    });
    if (alternatives.length)
      totals.factorBasis = {
        ...totals.factorBasis,
        alternatives: alternatives.map(({ option, basis }) => ({ replaces: option.insteadOf!, line: basis })),
      };
    // The price-first test's other answers: priced in their pair's place, as an option is, and kept nowhere.
    const testTotals: Array<{ lineKey: string; otherTotalPence: number }> = [];
    for (const { line: other, materials } of testOptions) {
      if (!countedKeys.has(other.insteadOf ?? '')) continue;
      try {
        const result = priceLinesAtPriceCard(
          rateLines.map((line) =>
            line.lineId === other.insteadOf ? rateLineOf({ line: other, materials }) : line,
          ),
          card,
          { config: factorConfig, inputs: structuredClone(factorInputs) },
        );
        testTotals.push({ lineKey: other.lineKey, otherTotalPence: result.finalPricePence });
      } catch {
        // A test line that cannot be priced leaves its question unmeasured; it never costs the quote.
      }
    }
    return { totals, alternatives, testTotals };
  };

  /** What a version keeps of the card it was priced at. */
  const record = (totals: RateCardTotals) => ({
    engine: 'rate_card',
    priceCard: { version: card.version, ref: `pricecard:v${card.version}` },
    ...(payBasis.kind === 'rate_card' ? { payRateCard: payBasis.card } : { payTiers: payBasis.tiers }),
    payRateCardRef: payBasis.ref,
    adjustments: totals.guardrails.adjustments,
    ...(totals.priceBuckets ? { priceBuckets: totals.priceBuckets } : {}),
    factors: totals.factors,
    factorBasis: totals.factorBasis,
  });

  return { settings, neutralFlex, price, record };
}

/** The words the quote page is headed with, kept on the version. */
const cardMessaging = (
  headline: { contextualHeadline: string; jobTopLine: string },
  proposalSummary: string,
  lineCount: number,
) => ({
  contextualHeadline: headline.contextualHeadline,
  contextualMessage: '',
  jobTopLine: headline.jobTopLine,
  proposalSummary,
  valueBullets: [],
  whatsappValueLines: [],
  whatsappClosing: '',
  layoutTier: getLayoutTier(lineCount),
  bookingModes: [],
  requiresHumanReview: false,
});

/**
 * Store the quote agent's draft as the job's draft quote, priced at the rate card: labour at his
 * hourly rate, price-list materials at his markup, the minimum charge, and the date tiers' prices from
 * config (PRD requirements 13, 17 and 21). A redraft supersedes the draft that stands, so the new
 * version carries a diff against it (requirement 14). A redraft from a version a person approved is a
 * revision instead: it waits beside that version, which stays the customer's to book, until it is
 * approved and replaces it. The draft then goes out as the engine's does (`priceDraft`): approved by
 * the system and sent, whether or not a handyman holds the job; a draft awaiting the customer's
 * answers waits for its redraft instead.
 *
 * The agent ran before this and outside any transaction; nothing here calls a model.
 */
export async function draftAgentQuote(
  db: Database,
  context: BusinessContext,
  input: AgentDraftInput,
  now: Date = new Date(),
  assertCurrent?: (scope: BusinessScope) => Promise<void>,
  onDraft?: (scope: BusinessScope, draft: DraftedQuote) => Promise<void>,
): Promise<DraftedQuote> {
  if (!isUuid(input.jobId)) throw new JobNotFoundError(input.jobId);
  const counted = input.lines.filter((line) => !line.insteadOf);
  const options = input.lines.filter((line) => line.insteadOf);
  if (!counted.length) throw new QuoteEditRejectedError(['A draft needs at least one line.']);
  const pairOf = new Set(options.map((option) => option.insteadOf));
  if (
    pairOf.size !== options.length ||
    options.some((option) => !counted.some((line) => line.lineKey === option.insteadOf))
  )
    throw new QuoteEditRejectedError(['An either-or option names one other line of the draft, once.']);
  return withQuoteEconomics(db, context, async (scope) => {
    let [quote] = await scope.tx
      .select({ id: quotes.id })
      .from(quotes)
      .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.jobId, input.jobId)));
    const receipt = async (): Promise<DraftedQuote | null> =>
      quote ? storedAgentDraft(scope, { jobId: input.jobId, attemptKey: input.attemptKey }) : null;
    const previous = await receipt();
    if (previous) {
      await onDraft?.(scope, previous);
      return previous;
    }
    await assertCurrent?.(scope);
    const [job] = await scope.tx
      .select({
        id: jobs.id,
        scopeVersion: jobs.scopeVersion,
        stage: jobs.stage,
        customerPartyId: jobs.customerPartyId,
        propertyId: jobs.propertyId,
        customerTimeframe: jobs.customerTimeframe,
      })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)))
      .for('update');
    if (!job) throw new JobNotFoundError(input.jobId);
    [quote] = await scope.tx
      .select({ id: quotes.id })
      .from(quotes)
      .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.jobId, input.jobId)));
    const concurrent = await receipt();
    if (concurrent) {
      await onDraft?.(scope, concurrent);
      return concurrent;
    }
    if (input.expectedScopeVersion != null && job.scopeVersion !== input.expectedScopeVersion)
      throw new StaleQuoteScopeError(input.jobId);
    if (input.sourceVersionId) {
      const source = await loadQuoteVersion(scope, input.sourceVersionId);
      if (!source || source.jobId !== input.jobId) throw new StaleQuoteScopeError(input.sourceVersionId);
      // The current input may be the answer this redraft incorporates, so it need not already
      // be handled. The caller's currentness guard protects drafting; approval and checkout
      // still require all pending input to be resolved through assertQuoteScopeCurrent.
      if (source.scopeVersion !== job.scopeVersion) throw new StaleQuoteScopeError(input.sourceVersionId);
    }
    if (!quote) {
      quote = { id: randomUUID() };
      await scope.tx
        .insert(quotes)
        .values({ id: quote.id, businessId: scope.businessId, jobId: input.jobId });
      await appendEvent(scope, {
        type: 'quote.opened',
        actor: QUOTE_AGENT,
        subjectId: quote.id,
        payload: { jobId: input.jobId },
        idempotencyKey: `quote.opened:${input.jobId}`,
        jobId: input.jobId,
      });
    }

    const live = await liveVersions(scope, quote.id);
    const approvedBy = live.current?.status === 'approved' ? live.current.approvedBy : null;
    const beforeAcceptance = STAGES_BEFORE_ACCEPTANCE.includes(job.stage);
    // Handy's own price under customer picks, approved by the system before the customer has accepted
    // it, is redrafted like a draft: nobody stands behind it, and the redraft replaces it.
    const handyPrice = beforeAcceptance && approvedBy === PICKS_APPROVER;
    // So is the price the job's handyman approved while handymen still priced, by a redraft named
    // from it or from a revision once left beside it for him: Handy prices a change to it.
    const handymanPrice =
      beforeAcceptance &&
      !!input.sourceVersionId &&
      (input.sourceVersionId === live.current?.id || input.sourceVersionId === live.revision?.id) &&
      (await approvedByLead(scope, input.jobId, approvedBy));
    if (live.current?.status === 'approved' && !handyPrice && !handymanPrice)
      throw new StaleQuoteVersionError(live.current.id, 'approved', 'a draft');
    if (input.sourceVersionId && !handymanPrice && live.current?.id !== input.sourceVersionId)
      throw new StaleQuoteVersionError(input.sourceVersionId, 'superseded', 'the redraft source');
    const supersedes = input.sourceVersionId || handyPrice ? live.current : null;
    // A redraft from a waiting revision carries its diff and factors: it is the later reading.
    const sourceVersion = supersedes
      ? await loadQuoteVersion(scope, handymanPrice ? input.sourceVersionId! : supersedes.id)
      : null;
    const priorBasis = sourceVersion
      ? (PricingRecord.parse(sourceVersion.pricing).factorBasis as PriceFactorBasis | undefined)
      : undefined;

    const latest = live.current ?? live.held;
    // A draft that supersedes nothing by name still replaces the quote Ben made, so it is read too.
    const quoted = sourceVersion ?? (latest ? await loadQuoteVersion(scope, latest.id) : null);
    const lines: CardLine[] = [];
    const bens = new Set<string>();
    const skuLookup = await loadSkuLookup(scope);
    for (const line of input.lines) {
      const kept = bensLine(line, quoted);
      if (kept) bens.add(line.lineKey);
      lines.push(kept ?? { line, materials: await draftMaterials(line, skuLookup) });
    }
    const pricer = await cardPricer(scope, {
      jobId: input.jobId,
      job,
      lineKeys: counted.map((line) => line.lineKey),
      priorBasis,
      pricedForPartyId: input.pricedForPartyId,
      pricingContext: input.pricingContext,
      flexDays: input.flexDays,
      now,
    });
    const { settings } = pricer;
    const testLines: CardLine[] = [];
    for (const line of input.testAlternatives ?? []) {
      try {
        testLines.push({ line, materials: await draftMaterials(line, skuLookup) });
      } catch {
        // An item the price list does not hold leaves that question unmeasured; it never costs the quote.
      }
    }
    const { totals, alternatives, testTotals } = pricer.price(lines, testLines);
    const versionId = randomUUID();
    const quoteId = quote.id;
    let versionNo = 0;
    const write = async (scope: BusinessScope) => {
      for (const version of [live.current, live.held, handymanPrice ? live.revision : null]) {
        if (!version) continue;
        await supersede(scope, version, { versionId, actor: QUOTE_AGENT, jobId: input.jobId, at: now });
      }
      versionNo = await nextVersionNo(scope, quoteId);
      const depositPence = depositFor(
        totals.finalPricePence,
        totals.totalMaterialsWithMarginPence,
        settings.depositPercent,
      );
      const priced = new Map(totals.lineItems.map((l) => [l.lineId, l]));
      await writeVersion(scope, {
        id: versionId,
        quoteId: quote.id,
        jobId: input.jobId,
        versionNo,
        status: 'draft',
        supersedesVersionId: supersedes?.id ?? null,
        scopeVersion: job.scopeVersion,
        createdBy: QUOTE_AGENT,
        at: now,
        approvedBy: null,
        envelope: null,
        engineTotalPence: totals.finalPricePence,
        totals,
        depositPence,
        band: null,
        pricing: {
          ...pricer.record(totals),
          lineConfidence: Object.fromEntries(input.lines.map((l) => [l.lineKey, l.confidence])),
          ...(input.surveyNeeded ? { surveyNeeded: true } : {}),
        },
        messaging: input.headline ? cardMessaging(input.headline, input.explanation, counted.length) : null,
        vatRateBps: await vatRateFor(scope, settings),
        lines: lines
          .filter(({ line }) => !line.insteadOf)
          .map(({ line }) =>
            (bens.has(line.lineKey) ? manualLineToWrite : agentLineToWrite)(
              line,
              priced.get(line.lineKey) as PricedLine,
            ),
          ),
        alternatives: alternatives.map(({ option, priced }) => ({
          ...(bens.has(option.lineKey) ? manualLineToWrite : agentLineToWrite)(option, priced),
          insteadOf: option.insteadOf!,
          eitherOr: option.insteadOf!,
        })),
        idempotencyKey: `quote.agent_draft:${input.attemptKey}`,
        openQuestions: input.openQuestions,
        explanation: input.explanation,
        pricedFor: input.pricedForPartyId ? partyActor(input.pricedForPartyId) : null,
        flexDays: input.flexDays,
      });
      if (typeof input.scopeConfident === 'boolean')
        await judgeInstantPrice(scope, {
          quoteId: quote.id,
          jobId: input.jobId,
          scopeVersion: job.scopeVersion,
          modelConfident: input.scopeConfident,
          note: input.scopeNote ?? null,
          lineConfidences: input.lines.map((line) => line.confidence),
          openQuestionImpacts: input.openQuestions.map((q) => q.impact),
          by: QUOTE_AGENT,
          attemptKey: input.attemptKey,
          now,
        });
    };
    // Where a revision waits the customer has asked for a different charge: the redraft replaces it
    // even if it charges what the approved version does.
    if (input.keepIfUnchanged && (handyPrice || (handymanPrice && !live.revision)) && sourceVersion) {
      // The redraft is written inside a savepoint and read back as stored, so the comparison is of
      // two stored versions (discount recovery and rounding included). Charging the same, it is
      // undone whole: no supersession, no closed checkout, no event, and the standing version and its
      // price lock are exactly as they were.
      const kept = new StandingPriceKept();
      try {
        await scope.tx.transaction(async (tx) => {
          const inner = { ...scope, tx };
          await write(inner);
          const written = await loadQuoteVersion(inner, versionId);
          if (written && sameCharge(sourceVersion, written)) throw kept;
        });
      } catch (error) {
        if (error !== kept) throw error;
        const standing: DraftedQuote = {
          quoteId,
          versionId: sourceVersion.id,
          versionNo: sourceVersion.versionNo,
          created: false,
          unchanged: true,
        };
        await onDraft?.(scope, standing);
        return standing;
      }
    } else await write(scope);
    await onDraft?.(scope, { quoteId, versionId, versionNo, created: true });
    if (input.holdForRestart && !input.awaitingAnswers) await holdRestartedDraft(scope, versionId, now);
    else if (!input.awaitingAnswers) await priceDraft(scope, input.jobId, versionId, now);
    return {
      quoteId,
      versionId,
      versionNo,
      created: true,
      ...(testTotals.length
        ? { priceFirst: testTotals.map((t) => ({ ...t, quoteTotalPence: totals.finalPricePence })) }
        : {}),
    };
  });
}

async function loadDecisionVersion(scope: BusinessScope, versionId: string) {
  const version = isUuid(versionId) ? await loadQuoteVersion(scope, versionId) : null;
  if (!version) throw new QuoteVersionNotFoundError(versionId);
  await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, version.jobId)))
    .for('no key update');
  const current = await loadQuoteVersion(scope, versionId);
  if (!current) throw new QuoteVersionNotFoundError(versionId);
  return current;
}

// ---------------------------------------------------------------- Ben's quote, made by hand

export class ManualQuoteConflictError extends Error {
  constructor() {
    super('Reload and review the quote: this job or its price has changed.');
  }
}

async function requireManualOperator(scope: BusinessScope, partyId: string) {
  const principal = isUuid(partyId) ? await loadPrincipal(scope, partyId) : null;
  if (!principal || !can(principal, 'approvals.decide'))
    throw new PermissionDeniedError(partyId, 'approvals.decide');
}

const EMERGENCY_SIGNALS: ContextualSignals = { ...STANDARD_SIGNALS, urgency: 'emergency' };

/** What the price is worked out for on a job nobody holds: who it would go to, and their day. */
export interface ManualQuoteVisit {
  pricedForPartyId: string | null;
  pricingContext?: PricingContext;
  flexDays: FlexDays;
}

export interface ManualQuoteInput {
  jobId: string;
  byPartyId: string;
  /**
   * Written as this actor, not the party, and approved by the system at once with no message to the
   * customer: a night make-safe visit's price, which the booking step charges and tells about itself.
   */
  systemActor?: Actor;
  /** A `ManualQuoteRequest`. */
  request: unknown;
  visit?: ManualQuoteVisit;
}

/** The quote as it would be written, priced. The message that carries it is not the writer's. */
export type ManualQuotePricing = Omit<ManualQuotePreview, 'message' | 'landlord'>;

function readManualRequest(body: unknown): ManualQuoteRequest {
  const parsed = ManualQuoteRequest.safeParse(body);
  if (!parsed.success)
    throw new QuoteEditRejectedError(
      parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
    );
  const { jobs: entries, emergency } = parsed.data;
  if (new Set(entries.map((entry) => entry.lineKey)).size !== entries.length)
    throw new QuoteEditRejectedError(['Each job is on the quote once.']);
  const options = entries.filter((entry) => entry.insteadOf);
  const pairs = new Set(options.map((option) => option.insteadOf));
  if (
    options.length === entries.length ||
    pairs.size !== options.length ||
    options.some((option) => !entries.some((entry) => !entry.insteadOf && entry.lineKey === option.insteadOf))
  )
    throw new QuoteEditRejectedError(['Each either-or option goes with one other job on the quote.']);
  if (options.some((option) => option.typedPricePence != null))
    throw new QuoteEditRejectedError(['An either-or option is priced by Handy.']);
  const words = entries.map(({ title, steps, assumptions, notIncluded, materials }) => ({
    title,
    steps,
    assumptions,
    notIncluded,
    parts: materials.map((part) => ('name' in part ? part.name : '')),
  }));
  // Handy does not price gas work, and a typed job is no way round that: it is refused by name so Ben
  // takes it out, rather than priced as the placeholder the card showed while Handy read it.
  const gas = entries.filter((entry) => namesGasWork(entry.title));
  if (gas.length)
    throw new QuoteEditRejectedError(
      gas.map((entry) => `"${entry.title}" is gas work, which Handy does not price.`),
    );
  if (findMoneyInText([words, parsed.data.words ?? []]).length)
    throw new QuoteEditRejectedError([
      'Leave amounts of money out of the words: a price goes in its own field.',
    ]);
  if (emergency && entries.some((entry) => entry.typedPricePence != null))
    throw new QuoteEditRejectedError(['An emergency is priced at the published rate: use Handy’s prices.']);
  return parsed.data;
}

/** The job, locked, and the quote it holds. */
async function manualTarget(scope: BusinessScope, jobId: string) {
  if (!isUuid(jobId)) throw new JobNotFoundError(jobId);
  const [job] = await scope.tx
    .select()
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    .for('update');
  if (!job) throw new JobNotFoundError(jobId);
  const [quote] = await scope.tx
    .select({ id: quotes.id })
    .from(quotes)
    .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.jobId, job.id)));
  const live = quote ? await liveVersions(scope, quote.id) : null;
  const found = live?.current ?? live?.held ?? null;
  const standing = found ? await loadQuoteVersion(scope, found.id) : null;
  return { job, quoteId: quote?.id ?? null, live, standing };
}

type ManualTarget = Awaited<ReturnType<typeof manualTarget>>;

/**
 * The quote Ben's card opens on: the standing version, kept even when the customer has written since,
 * because what he is changing is what was quoted. A reading, which locks nothing.
 */
export async function loadManualStanding(scope: BusinessScope, jobId: string) {
  const [quote] = await scope.tx
    .select({ id: quotes.id })
    .from(quotes)
    .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.jobId, jobId)));
  if (!quote) return null;
  const live = await liveVersions(scope, quote.id);
  const found = live.current ?? live.held;
  return { quoteId: quote.id, version: found ? await loadQuoteVersion(scope, found.id) : null };
}

/** Ben changes a quote until the customer accepts it. */
export const manualQuoteOpen = (job: { stage: JobStage; closedAt: Date | null }): boolean =>
  !job.closedAt && STAGES_BEFORE_ACCEPTANCE.includes(job.stage);

function assertManualOpen({ job }: ManualTarget) {
  if (!manualQuoteOpen(job)) throw new ManualQuoteConflictError();
}

const wordList = (value: unknown, max: number, items: number): string[] =>
  (Array.isArray(value) ? value : [])
    .flatMap((words) => (typeof words === 'string' && words.trim() ? [words.trim().slice(0, max)] : []))
    .slice(0, items);

function manualPartOf(part: PricedMaterial): ManualQuoteMaterial {
  const supplied = part.customerSupplies ? { customerSupplies: true } : {};
  if (part.receiptDocumentId)
    return {
      receiptDocumentId: part.receiptDocumentId,
      name: part.name.slice(0, 80),
      quantity: part.quantity,
      receiptUnitPence: part.unitCostPence,
    };
  if (part.skuCode) return { skuCode: part.skuCode, quantity: part.quantity, ...supplied };
  return {
    name: part.name.slice(0, 80),
    quantity: part.quantity,
    unitCostPence: part.unitCostPence,
    ...supplied,
  };
}

const factorBasisOf = (version: QuoteVersionView | null) =>
  version ? (PricingRecord.parse(version.pricing).factorBasis as PriceFactorBasis | undefined) : undefined;

const basisLineOf = (basis: PriceFactorBasis | undefined, lineKey: string, category: string) =>
  [...(basis?.lines ?? []), ...(basis?.alternatives ?? []).map((alternative) => alternative.line)].find(
    (line) => line.key === lineKey && line.category === category,
  );

function manualJobOf(line: QuoteLineView, basis: PriceFactorBasis | undefined): ManualQuoteJob {
  const typed = basisLineOf(basis, line.lineKey, line.category)?.typedPricePence;
  return {
    lineKey: line.lineKey,
    title: line.description.slice(0, MAX_TITLE_LENGTH),
    category: line.category as JobCategory,
    ...(line.subcategories.length ? { subcategories: [...line.subcategories] } : {}),
    minutes: Math.max(1, line.minutes),
    materials: line.materials.map(manualPartOf),
    steps: wordList(line.scopeSteps, 120, 6),
    assumptions: wordList(line.assumptions, 240, 12),
    notIncluded: wordList(line.notIncluded, 120, 8),
    ...(typed != null ? { typedPricePence: typed } : {}),
  };
}

/** A standing quote's jobs as Ben changes them: what he sends back unchanged prices as it stood. */
export const manualQuoteJobsOf = (version: QuoteVersionView): ManualQuoteJob[] => {
  const basis = factorBasisOf(version);
  return version.lines.filter((line) => line.status !== 'declined').map((line) => manualJobOf(line, basis));
};

async function manualParts(
  entry: ManualQuoteJob,
  skuLookup: Awaited<ReturnType<typeof loadSkuLookup>>,
  receipts: ReadonlySet<string>,
): Promise<PricedMaterial[]> {
  const listed: AgentDraftLine['materials'] = [];
  const typed: NonNullable<AgentDraftLine['allowances']> = [];
  const bought: PricedMaterial[] = [];
  for (const part of entry.materials) {
    if ('skuCode' in part)
      listed.push({
        ref: `sku:${part.skuCode}`,
        quantity: part.quantity,
        ...(part.customerSupplies ? { customerSupplies: true } : {}),
      });
    else if ('receiptDocumentId' in part) {
      if (!receipts.has(part.receiptDocumentId))
        throw new QuoteEditRejectedError([`The receipt for ${part.name} is not on this job.`]);
      bought.push({
        skuId: null,
        skuCode: null,
        name: part.name,
        quantity: part.quantity,
        unitCostPence: part.receiptUnitPence,
        receiptDocumentId: part.receiptDocumentId,
      });
    } else typed.push(part);
  }
  const priced = await draftMaterials(
    { description: entry.title, materials: listed, allowances: typed },
    skuLookup,
  );
  return [...priced, ...bought];
}

/**
 * The quote agent's lines as the jobs on Ben's card, their parts read from the price list by the
 * writer's own reading, so what Ben sends unchanged is priced as Handy's draft of them would be.
 * Nothing is written.
 */
export async function manualDraftOf(
  scope: BusinessScope,
  lines: readonly AgentDraftLine[],
): Promise<Pick<ManualQuoteDraft, 'jobs' | 'partNames'>> {
  const skuLookup = await loadSkuLookup(scope);
  const partNames: Record<string, string> = {};
  const jobsDrafted: ManualQuoteJob[] = [];
  for (const line of lines) {
    const materials = await draftMaterials(line, skuLookup);
    for (const part of materials) if (part.skuCode) partNames[part.skuCode] = part.name;
    const minutes = Math.min(MAX_LINE_MINUTES, Math.max(1, Math.round(line.minutes)));
    jobsDrafted.push({
      lineKey: line.lineKey,
      title: line.description.slice(0, MAX_TITLE_LENGTH),
      category: line.category,
      ...(line.subcategories?.length ? { subcategories: [...line.subcategories] } : {}),
      minutes,
      materials: materials.slice(0, MAX_MATERIALS_PER_LINE).map(manualPartOf),
      steps: wordList(line.scopeSteps, 120, 6),
      assumptions: wordList(line.assumptions, 240, 12),
      notIncluded: wordList(line.notIncluded, 120, 8),
      ...(line.unitCount != null && line.unitCount >= 2
        ? { unitCount: Math.min(MAX_MATERIAL_QUANTITY, line.unitCount) }
        : {}),
      ...(line.extraMinutes ? { extraMinutes: Math.min(line.extraMinutes, minutes) } : {}),
      ...(line.insteadOf ? { insteadOf: line.insteadOf } : {}),
    });
  }
  return { jobs: jobsDrafted, partNames };
}

/** Whether this person may ask Handy for a draft on this job now. Asked before a model is paid for. */
export async function assertManualDraftAllowed(
  scope: BusinessScope,
  input: { jobId: string; byPartyId: string; whole: boolean },
): Promise<void> {
  await requireManualOperator(scope, input.byPartyId);
  if (!isUuid(input.jobId)) throw new JobNotFoundError(input.jobId);
  const [job] = await scope.tx
    .select({ stage: jobs.stage, closedAt: jobs.closedAt })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
  if (!job) throw new JobNotFoundError(input.jobId);
  // A whole draft starts an empty quote; one that holds a price already is there to change.
  if (!manualQuoteOpen(job) || (input.whole && (await loadManualStanding(scope, input.jobId))?.version))
    throw new ManualQuoteConflictError();
}

/** A job of the request as a drafted line, keeping what the standing line records and Ben is not shown. */
function manualLine(
  entry: ManualQuoteJob,
  standing: QuoteVersionView | null,
  insteadOf?: string,
): CardLine['line'] {
  const was = [...(standing?.lines ?? []), ...(standing?.alternatives ?? [])].find(
    (line) => line.lineKey === entry.lineKey && line.category === entry.category,
  );
  const extra =
    entry.extraMinutes ?? basisLineOf(factorBasisOf(standing), entry.lineKey, entry.category)?.extraMinutes;
  const pair = insteadOf ?? entry.insteadOf;
  // The skills stay with the same work: the standing line of that key and category, still under the same
  // words. There a moved-over line may keep skills of two trades, but only those the standing line holds.
  // Other work takes only skills of its own category, and the standing list sent back unchanged under
  // new words is the form's stale copy of what the work was.
  const sameWork = !!was && was.description.slice(0, MAX_TITLE_LENGTH).trim() === entry.title.trim();
  const echoed =
    !!was &&
    !sameWork &&
    !!entry.subcategories &&
    entry.subcategories.length === was.subcategories.length &&
    entry.subcategories.every((key) => was.subcategories.includes(key));
  const pool = echoed ? [] : (entry.subcategories ?? (sameWork ? was.subcategories : []));
  const skills = [
    ...new Set([
      ...subcategoriesFor(entry.category, pool),
      ...(sameWork ? subcategoriesAcross(pool).filter((key) => was.subcategories.includes(key)) : []),
    ]),
  ];
  return {
    lineKey: entry.lineKey,
    description: entry.title,
    category: entry.category,
    subcategories: skills,
    minutes: entry.minutes,
    unitCount: entry.unitCount ?? was?.unitCount ?? null,
    ...(extra ? { extraMinutes: Math.min(extra, entry.minutes) } : {}),
    materials: [],
    confidence: 1,
    assumptions: entry.assumptions,
    notIncluded: entry.notIncluded,
    scopeSteps: entry.steps,
    ...(entry.typedPricePence != null ? { typedPricePence: entry.typedPricePence } : {}),
    ...(pair ? { insteadOf: pair } : {}),
  };
}

/**
 * Ben's price stays on a job a change did not touch (the founder, 4 Dec 2026): where Handy redrafts a
 * quote and says a job's work stands, and Ben typed that job's price, the job is carried over as
 * quoted, its time, parts, words and price. Handy prices the rest.
 */
function bensLine(line: AgentDraftLine, quoted: QuoteVersionView | null): CardLine | null {
  if (!line.unchanged || !quoted) return null;
  // The key names the job. Its category is Ben's own as quoted, whatever the redraft would file it under.
  const was = [...quoted.lines, ...quoted.alternatives].find(
    (old) =>
      old.lineKey === line.lineKey &&
      old.status !== 'declined' &&
      // A count that moved is changed work, whatever the draft says of it.
      (old.unitCount == null || line.unitCount == null || old.unitCount === line.unitCount),
  );
  const basis = factorBasisOf(quoted);
  if (!was || basisLineOf(basis, was.lineKey, was.category)?.typedPricePence == null) return null;
  return { line: manualLine(manualJobOf(was, basis), quoted, line.insteadOf), materials: was.materials };
}

/** The standing quote's either-or options that still have their pair among Ben's jobs. */
function keptOptions(standing: QuoteVersionView | null, entries: readonly ManualQuoteJob[]) {
  const basis = factorBasisOf(standing);
  return (standing?.alternatives ?? []).flatMap((option) => {
    const pair = standing!.lines.find((line) => line.eitherOr === option.eitherOr);
    const stands =
      option.status !== 'declined' &&
      entries.some((entry) => entry.lineKey === pair?.lineKey) &&
      !entries.some((entry) => entry.lineKey === option.lineKey || entry.insteadOf === pair?.lineKey);
    return stands ? [{ entry: manualJobOf(option, basis), insteadOf: pair!.lineKey }] : [];
  });
}

/** Ben's own line: his time, nobody's guess, and nothing left for him to check. */
const manualLineToWrite = (line: AgentDraftLine, priced: PricedLine): LineToWrite => ({
  priced,
  facts: {
    ...agentLineFacts(line),
    timeSource: 'operator',
    confidence: null,
    checkThis: false,
    checkReason: null,
    aiLabourPence: priced.guardedPricePence,
  },
});

/**
 * The heading the request carries; else the standing one while the jobs read as they did; otherwise
 * the plain one built from them.
 */
function manualWords(
  standing: QuoteVersionView | null,
  lines: readonly AgentDraftLine[],
  given?: ManualQuoteWords,
) {
  const titles = lines.map((line) => line.description);
  const unchanged =
    !!standing &&
    standing.lines.length === lines.length &&
    standing.lines.every(
      (was, i) => was.lineKey === lines[i]!.lineKey && was.description === lines[i]!.description,
    );
  const kept = unchanged
    ? z
        .looseObject({
          contextualHeadline: z.string(),
          jobTopLine: z.string(),
          proposalSummary: z.string(),
        })
        .safeParse(standing.messaging)
    : null;
  if (given)
    return {
      headline: given.headline,
      messaging: cardMessaging(
        { contextualHeadline: given.headline, jobTopLine: given.jobTopLine },
        given.summary,
        titles.length,
      ),
      explanation: given.summary || null,
    };
  const words = kept?.success
    ? kept.data
    : {
        contextualHeadline:
          titles.length === 1 ? 'One Visit, Fixed Price' : `${titles.length} Jobs, One Visit`,
        jobTopLine: joinNaturally(titles),
        proposalSummary: buildFallbackSummary(titles),
      };
  return {
    headline: words.contextualHeadline,
    messaging: cardMessaging(words, words.proposalSummary, titles.length),
    explanation: unchanged ? standing.explanation : null,
  };
}

const partsPence = (line: PricedLine) => line.materialsWithMarginPence;
const amountOf = (line: PricedLine) =>
  line.guardedPricePence + line.materialsWithMarginPence + line.adjustmentPence;
/** The most a typed price is searched to, in pounds: the contract's own ceiling. */
const MAX_TYPED_POUNDS = 1_000_000;

interface TypedReading {
  handyAmountPence: number;
  tooLow: boolean;
  leastPence?: number;
}

/**
 * Each typed price against the contribution floor, by trial pricings that write nothing. A price may
 * be typed where the whole quote still passes on every way of booking it and either-or pick, and
 * either that job passes sold alone or the price is not under Handy's own. The second half is what
 * keeps a typed price good after the customer takes the other jobs off.
 *
 * `lines` come back with any typed price under its parts' charge raised to it, so labour is never
 * negative; such a price is too low whatever the trials say.
 */
async function judgeTypedPrices(
  trial: (lines: readonly CardLine[]) => Promise<{ totals: RateCardTotals; passes: boolean }>,
  asTyped: readonly CardLine[],
) {
  const untyped = (line: CardLine): CardLine => {
    const rest = { ...line.line };
    delete rest.typedPricePence;
    return { ...line, line: rest };
  };
  const at = (line: CardLine, pence: number): CardLine => ({
    ...line,
    line: { ...line.line, typedPricePence: pence },
  });
  const replaced = (lines: readonly CardLine[], key: string, next: CardLine) =>
    lines.map((line) => (line.line.lineKey === key ? next : line));
  const bare = (await trial(asTyped.map(untyped))).totals.lineItems;
  const partsOf = new Map(bare.map((line) => [line.lineId, partsPence(line)]));
  const lines = asTyped.map((line) => {
    const typed = line.line.typedPricePence;
    return typed == null ? line : at(line, Math.max(typed, partsOf.get(line.line.lineKey) ?? 0, 1));
  });
  const everyPickPasses = async (picked: readonly CardLine[]) => {
    if (!(await trial(picked)).passes) return false;
    for (const option of picked.filter(({ line }) => line.insteadOf)) {
      const { insteadOf, ...line } = option.line;
      const swapped = picked
        .filter((other) => other !== option && other.line.insteadOf !== insteadOf)
        .map((other) => (other.line.lineKey === insteadOf ? { ...option, line } : other));
      if (!(await trial(swapped)).passes) return false;
    }
    return true;
  };
  const typedLines = asTyped.flatMap((entry, i) => {
    const typed = entry.line.typedPricePence;
    return typed == null || entry.line.insteadOf ? [] : [{ line: lines[i]!, typed }];
  });
  /** Whether a price may stand on one job of a quote whose other jobs are `among`. */
  const judge = async (line: CardLine, among: readonly CardLine[]) => {
    const key = line.line.lineKey;
    const without = await trial(replaced(among, key, untyped(line)));
    const handy = amountOf(without.totals.lineItems.find((priced) => priced.lineId === key)!);
    const parts = partsOf.get(key)!;
    const mayBe = async (pence: number) =>
      pence >= parts &&
      (await everyPickPasses(replaced(among, key, at(line, pence)))) &&
      (pence >= handy || (await trial([at(line, pence)])).passes);
    return { handy, parts, mayBe };
  };
  // The jobs too low beside Handy's prices for the rest. Each other job is judged with these at
  // Handy's price, so one low price never marks a fair one.
  const alone = new Set<string>();
  const handyElsewhere = lines.map((line) => (line.line.insteadOf ? line : untyped(line)));
  for (const { line, typed } of typedLines)
    if (!(await (await judge(line, handyElsewhere)).mayBe(typed))) alone.add(line.line.lineKey);
  const readings = new Map<string, TypedReading>();
  for (const { line, typed } of typedLines) {
    const key = line.line.lineKey;
    const among = lines.map((other) =>
      other.line.lineKey !== key && alone.has(other.line.lineKey) ? untyped(other) : other,
    );
    const { handy, parts, mayBe } = await judge(line, among);
    const tooLow = !(await mayBe(typed));
    let leastPence: number | undefined;
    if (tooLow) {
      let low = Math.max(1, Math.ceil(parts / 100));
      let high = Math.max(low, Math.ceil(handy / 100));
      let found = await mayBe(high * 100);
      while (!found && high < MAX_TYPED_POUNDS) {
        low = high + 1;
        high = Math.min(high * 2, MAX_TYPED_POUNDS);
        found = await mayBe(high * 100);
      }
      while (found && low < high) {
        const middle = Math.floor((low + high) / 2);
        if (await mayBe(middle * 100)) high = middle;
        else low = middle + 1;
      }
      if (found) leastPence = high * 100;
    }
    readings.set(key, { handyAmountPence: handy, tooLow, ...(leastPence ? { leastPence } : {}) });
  }
  return { lines, readings };
}

/** The three ways the customer's price page offers a date, by the tier that prices each, in its words. */
const CUSTOMER_DATE_CHOICES = [
  ['pick_a_day', 'Pick a day'],
  ['priority', 'Within 48 hours'],
  ['relax', 'Let us pick'],
] as const;

/**
 * Write Ben's quote as the job's next version, hand it to the customer as Handy's own price, and read
 * back what that did. `priceManualQuote` runs this inside a savepoint it undoes, so what Ben
 * checks is what a send stores.
 */
async function manualVersion(
  scope: BusinessScope,
  target: ManualTarget,
  request: ManualQuoteRequest,
  input: ManualQuoteInput,
  marks: { previewKey: string; requestKey: string },
  linkDelayMs: number | null = 0,
  now = new Date(),
  /**
   * A redraft of a price the customer accepted (`redraftAcceptedQuote`): written beside it as a
   * revision, which replaces nothing and sends nothing, for the caller to offer once it passes.
   */
  offer = false,
) {
  const { job, live, standing } = target;
  const by = input.systemActor ?? partyActor(input.byPartyId);
  const lead = await liveLeadPartyId(scope, job.id);
  const pricedForPartyId = lead ?? input.visit?.pricedForPartyId ?? null;
  const pricedFor = pricedForPartyId ? partyActor(pricedForPartyId) : null;
  const flexDays = input.visit?.flexDays ?? {};
  const skuLookup = await loadSkuLookup(scope);
  const receipts = await receiptIds(scope, job.id);
  // An emergency is one price for the work as asked: it offers no other option.
  const entries: { entry: ManualQuoteJob; insteadOf?: string }[] = request.emergency
    ? request.jobs.filter((entry) => !entry.insteadOf).map((entry) => ({ entry }))
    : [...request.jobs.map((entry) => ({ entry })), ...keptOptions(standing, request.jobs)];
  const asTyped: CardLine[] = [];
  for (const { entry, insteadOf } of entries)
    asTyped.push({
      line: manualLine(entry, standing, insteadOf),
      materials: await manualParts(entry, skuLookup, receipts),
    });
  const counted = asTyped.filter(({ line }) => !line.insteadOf).map(({ line }) => line);
  const { settings } = await loadPricingSettings(scope);
  const vatRateBps = await vatRateFor(scope, settings);
  const versionId = randomUUID();
  // A job Ben quotes before anyone described it is named by his work, which his message then says.
  await titleUntitledJob(scope, {
    jobId: job.id,
    title: counted.map((line) => line.description).join('; '),
    by,
    key: versionId,
  });

  let totals: PricedTotals;
  let pricing: Record<string, unknown>;
  let toWrite: LineToWrite[];
  let alternatives: VersionToWrite['alternatives'];
  let readings = new Map<string, TypedReading>();
  const emergencyRate = request.emergency ? await loadEmergencyRate(scope) : null;
  if (request.emergency) {
    if (!emergencyRate)
      throw new QuoteEditRejectedError(['Set the emergency attendance rate in settings first']);
    totals = reprice(
      {
        lines: asTyped.map(({ line, materials }) => ({
          lineId: line.lineKey,
          description: line.description,
          category: line.category,
          timeEstimateMinutes: line.minutes,
          labour: { kind: 'reference' },
          materials,
          fixedTier: null,
        })),
        signals: EMERGENCY_SIGNALS,
        batchDiscountPercent: 0,
        emergencyRate,
      },
      settings,
    );
    pricing = {
      signals: EMERGENCY_SIGNALS,
      batchDiscountPercent: 0,
      emergencyRate,
      emergencyMinimum: Object.fromEntries(
        totals.lineItems.map((line) => [line.lineId, line.adjustmentPence]),
      ),
    };
    toWrite = counted.map((line, i) => manualLineToWrite(line, totals.lineItems[i]!));
  } else {
    const pricer = await cardPricer(scope, {
      jobId: job.id,
      job,
      lineKeys: counted.map((line) => line.lineKey),
      priorBasis: factorBasisOf(standing),
      pricedForPartyId,
      pricingContext: input.visit?.pricingContext,
      flexDays,
      now,
    });
    const tiers = await loadFlexConfig(scope);
    // The writer's own two steps on a draft, the discount recovery and the floor, on a price kept nowhere.
    const trial = async (lines: readonly CardLine[]) => {
      const { totals } = pricer.price(lines);
      const record: Record<string, unknown> = pricer.record(totals);
      const costLines = totals.lineItems.map((priced) => ({
        category: priced.category,
        minutes: priced.timeEstimateMinutes,
        materials: priced.materials,
        labourPence: priced.guardedPricePence,
        materialsPence: priced.materialsWithMarginPence,
        adjustmentPence: priced.adjustmentPence,
        vatRateBps,
      }));
      let passes = false;
      try {
        const economics = await loadEconomicsContext(
          scope,
          record,
          settings.handymanLabourSharePercent,
          job.id,
          null,
          pricedFor,
        );
        const terms = await quotePaymentTerms(scope, record);
        recoverDraftDiscount(economics, totals, costLines, record, versionId, terms);
        const options = flexOptionsFor(
          flexConfigForPricing(tiers, record).config,
          totals,
          settings.depositPercent,
          flexDays,
          'labour',
        );
        const prepared = await prepareEconomics(economics, costLines, options, terms, true);
        passes = prepared.outcomes.every((outcome) => outcome.passed);
      } catch (error) {
        if (!(error instanceof QuoteEconomicsError)) throw error;
      }
      return { totals, passes };
    };
    const judged = await judgeTypedPrices(trial, asTyped);
    readings = judged.readings;
    const priced = pricer.price(judged.lines);
    totals = priced.totals;
    pricing = pricer.record(priced.totals);
    const byKey = new Map(priced.totals.lineItems.map((line) => [line.lineId, line]));
    toWrite = judged.lines
      .filter(({ line }) => !line.insteadOf)
      .map(({ line }) => manualLineToWrite(line, byKey.get(line.lineKey)!));
    alternatives = priced.alternatives.map(({ option, priced }) => ({
      ...manualLineToWrite(option, priced),
      insteadOf: option.insteadOf!,
      eitherOr: option.insteadOf!,
    }));
  }

  let quoteId = target.quoteId;
  if (!quoteId) {
    quoteId = randomUUID();
    await scope.tx.insert(quotes).values({ id: quoteId, businessId: scope.businessId, jobId: job.id });
    await appendEvent(scope, {
      type: 'quote.opened',
      actor: by,
      subjectId: quoteId,
      payload: { jobId: job.id },
      jobId: job.id,
      idempotencyKey: `quote.opened:${job.id}`,
    });
  }
  // A redraft leaves the accepted price standing until the customer accepts the new one; it replaces
  // only an earlier redraft nobody has accepted.
  for (const version of offer
    ? [live?.held, live?.revision, live?.offered]
    : [live?.current, live?.held, live?.revision]) {
    if (version) await supersede(scope, version, { versionId, actor: by, jobId: job.id, at: now });
  }
  const versionNo = await nextVersionNo(scope, quoteId);
  const words = manualWords(standing, counted, request.words);
  await writeVersion(scope, {
    id: versionId,
    quoteId,
    jobId: job.id,
    versionNo,
    status: offer ? 'revision' : 'draft',
    supersedesVersionId: standing?.id ?? null,
    scopeVersion: job.scopeVersion,
    createdBy: by,
    at: now,
    approvedBy: null,
    envelope: null,
    engineTotalPence: totals.finalPricePence,
    totals,
    depositPence: depositFor(
      totals.finalPricePence,
      totals.totalMaterialsWithMarginPence,
      settings.depositPercent,
    ),
    band: null,
    pricing: { ...pricing, manualPreviewKey: marks.previewKey, manualRequestKey: marks.requestKey },
    messaging: words.messaging,
    vatRateBps,
    lines: toWrite,
    ...(alternatives?.length ? { alternatives } : {}),
    idempotencyKey: `quote.manual:${versionId}`,
    openQuestions: [],
    explanation: words.explanation,
    pricedFor,
    flexDays: request.emergency ? null : flexDays,
  });
  // Ben priced it himself: his price is bookable at once, as the first available handyman. A redraft's
  // job is already booked on the price it replaces.
  if (!offer) await overrideInstantPrice(scope, { jobId: job.id, instant: true, by });

  const written = (await loadQuoteVersion(scope, versionId))!;
  const underFloor = (written.pricing as { marginCheckPassed?: boolean }).marginCheckPassed === false;
  let held: ManualQuotePreview['held'] = await quoteInputHold(scope, written);
  if (!held && !(await addressesOfParty(scope, job.customerPartyId)).length) held = 'no_address';
  const blocked = held !== null;
  // A redraft is offered or refused by `redraftAcceptedQuote`: nothing goes to the customer from here.
  if (!offer && !held && !underFloor && input.systemActor) {
    // Nobody is asked to take it and no link is sent: the visit's own steps carry it on.
    if (!(await approveForPicks(scope, versionId, now))) held = 'nobody_to_offer';
  } else if (!offer && !held && !underFloor) {
    await priceDraft(scope, job.id, versionId, now, linkDelayMs);
    if ((await loadQuoteVersion(scope, versionId))!.status !== 'approved') held = 'nobody_to_offer';
    else if (await awaitsTenantDays(scope, job.id)) held = 'tenant_days';
  }

  const flex = flexOptionsOf(written.flexOptions);
  const charge = (line: QuoteLineView) => [
    line.lineKey,
    line.description,
    line.category,
    line.minutes,
    line.labourPence,
    line.materialsPence,
    line.adjustmentPence,
    line.vatRateBps,
    line.materials.map((m) => [m.name, m.quantity, m.unitCostPence, !!m.customerSupplies]),
    line.scopeSteps,
    line.assumptions,
    line.notIncluded,
  ];
  // Everything the customer would read and pay, and what it stands on: nothing that differs by writing.
  // Their latest message is part of that, and a tenant's on their landlord's job: `quoteInputHold` sees
  // none that arrived before this writing, so without them a send would pass one that landed after
  // Ben's check.
  const heardThrough: number[] = [];
  for (const partyId of new Set([job.customerPartyId, contactOfJob(job)]))
    heardThrough.push(await customerInputSequence(scope, partyId));
  const previewKey = createHash('sha256')
    .update(
      JSON.stringify([
        scope.businessId,
        job.id,
        job.scopeVersion,
        standing?.id ?? null,
        heardThrough,
        !!request.emergency,
        written.totalPence,
        written.depositPence,
        written.lines.map(charge),
        written.alternatives.map(charge),
        flex?.tiers.map((tier) => [tier.tier, tier.totalPence, tier.depositPence]) ?? null,
      ]),
    )
    .digest('hex');
  const typedKeys = new Set(
    request.jobs.filter((entry) => entry.typedPricePence != null).map((entry) => entry.lineKey),
  );
  const result: ManualQuotePricing = {
    previewKey,
    ...(emergencyRate ? { emergencyRate } : {}),
    headline: words.headline,
    totalPence: written.totalPence,
    depositPence: written.depositPence,
    jobs: written.lines.map((line) => {
      const reading = readings.get(line.lineKey);
      return {
        lineKey: line.lineKey,
        title: line.description,
        minutes: line.minutes,
        amountPence: line.linePence,
        handyAmountPence: reading?.handyAmountPence ?? line.linePence,
        typed: typedKeys.has(line.lineKey),
        tooLow: reading?.tooLow ?? false,
        ...(reading?.leastPence != null ? { leastPence: reading.leastPence } : {}),
        steps: wordList(line.scopeSteps, 120, 6),
        materials: line.materials.map((m) => ({
          name: m.name,
          quantity: m.quantity,
          estimate: !!m.estimate,
        })),
      };
    }),
    ...(written.alternatives.length
      ? {
          options: written.alternatives.map((line) => ({
            lineKey: line.lineKey,
            insteadOf: written.lines.find((pair) => pair.eitherOr === line.eitherOr)!.lineKey,
            title: line.description,
            minutes: line.minutes,
            amountPence: line.linePence,
          })),
        }
      : {}),
    longerVisitDiscountPence: written.discountPence || null,
    dates: CUSTOMER_DATE_CHOICES.flatMap(([id, label]) => {
      const priced = flex?.tiers.find((tier) => tier.tier === id);
      return priced ? [{ tier: id, label, totalPence: priced.totalPence }] : [];
    }),
    held,
    canSend: !underFloor && !blocked && ![...readings.values()].some((reading) => reading.tooLow),
    replaces: standing
      ? {
          versionId: standing.id,
          byHandy: standing.createdBy.startsWith('agent:'),
          sent: standing.status === 'approved',
        }
      : null,
  };
  return { result, quoteId, versionId, versionNo };
}

/** A tenant's repair whose approved price the quote-link sender keeps until the tenant has given days. */
const awaitsTenantDays = async (scope: BusinessScope, jobId: string) =>
  (await landlordQuoteOf(scope, jobId))?.days.length === 0;

/** Thrown inside the preview's savepoint to undo everything it wrote. */
class PreviewOnly extends Error {}

/** What Ben would send, priced as a send would store it. Nothing is written, and no model is asked. */
export async function priceManualQuote<Read = undefined>(
  db: Database,
  context: BusinessContext,
  input: ManualQuoteInput,
  /** Read the job as the send would leave it, before it is undone. */
  read?: (trial: BusinessScope) => Promise<Read>,
): Promise<ManualQuotePricing & { read: Read }> {
  return withBusiness(db, context, async (scope) => {
    await requireManualOperator(scope, input.byPartyId);
    const request = readManualRequest(input.request);
    const undo = new PreviewOnly();
    let priced: (ManualQuotePricing & { read: Read }) | undefined;
    try {
      await scope.tx.transaction(async (tx) => {
        const trial = { ...scope, tx };
        // A tenant's repair is the landlord's to pay, so the preview prices it as the send will.
        await handRepairToLandlord(trial, { jobId: input.jobId, by: partyActor(input.byPartyId) });
        const target = await manualTarget(trial, input.jobId);
        assertManualOpen(target);
        const marks = { previewKey: 'preview', requestKey: 'preview' };
        const { result } = await manualVersion(trial, target, request, input, marks);
        priced = { ...result, read: (await read?.(trial)) as Read };
        throw undo;
      });
    } catch (error) {
      if (error !== undo) throw error;
    }
    return priced!;
  });
}

export interface StartedManualQuote extends DraftedQuote {
  /** Why it waits instead of going; null once its message is queued. */
  held: ManualQuotePreview['held'];
}

/** Review-and-send: Ben's price goes to the customer as Handy's own, on a job held or not (`priceDraft`). */
export async function startManualQuote(
  db: Database,
  context: BusinessContext,
  input: ManualQuoteInput & {
    previewKey: string;
    /** How long the queue waits before carrying the message, where the caller carries it now. Null: no message at all. */
    linkDelayMs?: number | null;
    /** Ben keeps this price under the link the customer holds: recorded in the transaction that prices it. */
    savedUnderLink?: boolean;
  },
): Promise<StartedManualQuote> {
  return withQuoteEconomics(db, context, async (scope) => {
    const started = await startManualQuoteIn(scope, input);
    // The same save again finds its record already there, so a repeat cannot fail on it.
    if (input.savedUnderLink && !started.held) {
      const key = `quote.version_saved_under_link:${started.versionId}`;
      const [seen] = await scope.tx
        .select({ id: events.id })
        .from(events)
        .where(and(eq(events.businessId, scope.businessId), eq(events.idempotencyKey, key)));
      if (!seen)
        await appendEvent(scope, {
          type: 'quote.version_saved_under_link',
          actor: partyActor(input.byPartyId),
          subjectId: started.versionId,
          payload: {},
          idempotencyKey: key,
          jobId: input.jobId,
        });
    }
    return started;
  });
}

async function startManualQuoteIn(
  scope: BusinessScope,
  input: ManualQuoteInput & { previewKey: string; linkDelayMs?: number | null },
): Promise<StartedManualQuote> {
  {
    await requireManualOperator(scope, input.byPartyId);
    const request = readManualRequest(input.request);
    const requestKey = createHash('sha256').update(JSON.stringify(request)).digest('hex');
    await handRepairToLandlord(scope, { jobId: input.jobId, by: partyActor(input.byPartyId) });
    if (await treeHomeUnproven(scope, input.jobId))
      throw new QuoteEditRejectedError([
        'This customer rents more than one home and has not said which the tree is at: ask them before a price goes.',
      ]);
    const target = await manualTarget(scope, input.jobId);
    // The same send again, from a double press or a lost answer, is the quote already made.
    const record = (target.standing?.pricing ?? {}) as {
      manualPreviewKey?: string;
      manualRequestKey?: string;
    };
    if (
      target.standing &&
      target.standing.createdBy === partyActor(input.byPartyId) &&
      record.manualPreviewKey === input.previewKey &&
      record.manualRequestKey === requestKey
    )
      return {
        quoteId: target.quoteId!,
        versionId: target.standing.id,
        versionNo: target.standing.versionNo,
        created: false,
        held:
          target.standing.status !== 'approved'
            ? 'nobody_to_offer'
            : (await awaitsTenantDays(scope, input.jobId))
              ? 'tenant_days'
              : null,
      };
    assertManualOpen(target);
    const marks = { previewKey: input.previewKey, requestKey };
    const made = await manualVersion(scope, target, request, input, marks, input.linkDelayMs);
    if (made.result.jobs.some((job) => job.tooLow))
      throw new QuoteEditRejectedError(['A price is too low to make a profit.']);
    if (made.result.previewKey !== input.previewKey || !made.result.canSend)
      throw new ManualQuoteConflictError();
    return {
      quoteId: made.quoteId,
      versionId: made.versionId,
      versionNo: made.versionNo,
      created: true,
      held: made.result.held,
    };
  }
}

// ---------------------------------------------------------------- an accepted quote whose work changed

/**
 * What Ben's typed redraft of an accepted quote came to. Every answer carries the price the customer
 * accepted, which a change of the work hides from the quote as it stands (`acceptedPriceOf`).
 *
 *   stale_scope      he priced a scope the job has moved on from: nothing is priced or written, and
 *                    `scopeVersion` is the one to price
 *   scope_unchanged  the work is what they accepted: there is nothing to redraft
 *   previewed        the redraft priced as an offer would store it, written nowhere
 *   offered          the redraft he approved, beside the accepted price until the customer accepts it
 */
export type AcceptedRedraft =
  | { decision: 'stale_scope'; scopeVersion: number; accepted: AcceptedPrice }
  | { decision: 'scope_unchanged'; accepted: AcceptedPrice }
  | { decision: 'previewed'; preview: ManualQuotePricing; accepted: AcceptedPrice }
  | {
      decision: 'offered';
      versionId: string;
      versionNo: number;
      totalPence: number;
      depositPence: number;
      /** False where the same approval was already offered. */
      created: boolean;
      accepted: AcceptedPrice;
    };

export interface AcceptedRedraftInput extends ManualQuoteInput {
  /** The job's scope revision as Ben's screen read it when he priced the change. */
  scopeVersion: number;
  /** Absent, a preview. Present, the preview he approved: offered only while the price is still that one. */
  previewKey?: string;
}

/**
 * Ben's typed redraft of a quote the customer accepted before its work changed (R15 Q01 and Q03,
 * desk rulebook A13). Code decides first: a stale scope is refused and an unchanged one has nothing
 * to redraft, before anything is priced. The price is Ben's manual quote's, from Handy's price list,
 * and no model is asked. An approved redraft is offered, not sent: it replaces the accepted price only
 * when the customer accepts it (`acceptOfferedQuote`), and until then the accepted price stands.
 */
export async function redraftAcceptedQuote(
  db: Database,
  context: BusinessContext,
  input: AcceptedRedraftInput,
): Promise<AcceptedRedraft> {
  return withQuoteEconomics(db, context, async (scope) => {
    await requireManualOperator(scope, input.byPartyId);
    const request = readManualRequest(input.request);
    const target = await manualTarget(scope, input.jobId);
    const accepted = await acceptedPriceOf(scope, input.jobId);
    if (!accepted) throw new ManualQuoteConflictError();
    if (input.scopeVersion !== target.job.scopeVersion)
      return { decision: 'stale_scope', scopeVersion: target.job.scopeVersion, accepted };
    if (accepted.scopeVersion === target.job.scopeVersion) return { decision: 'scope_unchanged', accepted };
    if (input.previewKey === undefined) {
      const undo = new PreviewOnly();
      let preview: ManualQuotePricing | undefined;
      try {
        await scope.tx.transaction(async (tx) => {
          const marks = { previewKey: 'preview', requestKey: 'preview' };
          const trial = { ...scope, tx };
          preview = (await manualVersion(trial, target, request, input, marks, null, new Date(), true))
            .result;
          throw undo;
        });
      } catch (error) {
        if (error !== undo) throw error;
      }
      return { decision: 'previewed', preview: preview!, accepted };
    }
    const by = partyActor(input.byPartyId);
    const requestKey = createHash('sha256').update(JSON.stringify(request)).digest('hex');
    // The same approval again, from a double press or a lost answer, is the redraft already offered.
    const standing = target.live?.offered ? await loadQuoteVersion(scope, target.live.offered.id) : null;
    const record = (standing?.pricing ?? {}) as { manualPreviewKey?: string; manualRequestKey?: string };
    if (
      standing &&
      standing.approvedBy === by &&
      record.manualPreviewKey === input.previewKey &&
      record.manualRequestKey === requestKey
    )
      return {
        decision: 'offered',
        versionId: standing.id,
        versionNo: standing.versionNo,
        totalPence: standing.totalPence,
        depositPence: standing.depositPence,
        created: false,
        accepted,
      };
    const marks = { previewKey: input.previewKey, requestKey };
    const made = await manualVersion(scope, target, request, input, marks, null, new Date(), true);
    if (made.result.jobs.some((job) => job.tooLow))
      throw new QuoteEditRejectedError(['A price is too low to make a profit.']);
    if (made.result.previewKey !== input.previewKey || !made.result.canSend)
      throw new ManualQuoteConflictError();
    await offerRedraft(scope, made.versionId, by);
    return {
      decision: 'offered',
      versionId: made.versionId,
      versionNo: made.versionNo,
      totalPence: made.result.totalPence,
      depositPence: made.result.depositPence,
      created: true,
      accepted,
    };
  });
}

/** Ben approved his redraft: the revision is offered to the customer in his name, its lines his. */
async function offerRedraft(scope: BusinessScope, versionId: string, by: Actor): Promise<void> {
  const version = (await loadQuoteVersion(scope, versionId))!;
  const moved = await scope.tx
    .update(quoteVersions)
    .set({ status: 'offered', approvedBy: by, approvedAt: new Date() })
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quoteVersions.id, versionId),
        eq(quoteVersions.status, 'revision'),
      ),
    )
    .returning({ id: quoteVersions.id });
  if (!moved.length) throw new StaleQuoteVersionError(versionId, version.status, 'a redraft to offer');
  await appendEvent(scope, {
    type: 'quote.version_offered',
    actor: by,
    subjectId: versionId,
    payload: {
      quoteId: version.quoteId,
      versionNo: version.versionNo,
      totalPence: version.totalPence,
      depositPence: version.depositPence,
    },
    idempotencyKey: `quote.version_offered:${versionId}`,
    jobId: version.jobId,
  });
  await markLinesApproved(scope, versionId, by, version.jobId);
}

/** What a night make-safe visit's price came to, or why none was written. */
export type MakeSafeQuote =
  | { outcome: 'written'; versionId: string; totalPence: number; payPence: number }
  | { outcome: 'previewed'; totalPence: number; payPence: number }
  | { outcome: 'no_rate' | 'not_open' | 'over_limit' | 'not_approved'; totalPence?: number };

/** The line a night make-safe visit is priced as: the visit's minutes at the emergency rate. */
export const MAKE_SAFE_LINE_KEY = 'make-safe-visit';

/**
 * Price a night make-safe visit: one "Make-safe visit" line of `minutes` at the published emergency
 * rate (`quoting.emergency_rate`, minimum charge included), materials priced as usual and none
 * assumed. It is written as the job's next version and approved by the system, with no message to
 * anyone, only when the whole price is within `limitPence`: a price over it writes nothing, so the
 * landlord's standing price stays as it was. Without a rate nothing is written and the night offer
 * stays off.
 */
export async function writeMakeSafeQuote(
  scope: BusinessScope,
  input: { jobId: string; minutes: number; limitPence: number; by: Actor; preview?: boolean },
  now: Date = new Date(),
): Promise<MakeSafeQuote> {
  if (!(await loadEmergencyRate(scope))) return { outcome: 'no_rate' };
  const request = readManualRequest({
    emergency: true,
    jobs: [
      {
        lineKey: MAKE_SAFE_LINE_KEY,
        title: 'Make-safe visit',
        category: 'general_fixing',
        minutes: input.minutes,
        materials: [],
        steps: ['Stop the danger at its source or isolate it so the home is safe tonight'],
        assumptions: ['The visit makes the home safe and does not repair it'],
        notIncluded: ['Repairs beyond making safe, which are priced and booked in working hours'],
      },
    ],
  });
  const target = await manualTarget(scope, input.jobId);
  if (!manualQuoteOpen(target.job)) return { outcome: 'not_open' };
  const manual: ManualQuoteInput = {
    jobId: input.jobId,
    byPartyId: target.job.customerPartyId,
    systemActor: input.by,
    request,
  };
  const marks = { previewKey: `make-safe:${input.jobId}`, requestKey: `make-safe:${input.minutes}` };
  // The first pass is priced inside a savepoint it undoes, so a price over the limit leaves nothing behind.
  const undo = new PreviewOnly();
  let totalPence = 0;
  let payPence = 0;
  let goes = false;
  try {
    await scope.tx.transaction(async (tx) => {
      const trial = { ...scope, tx };
      const priced = await manualVersion(
        trial,
        await manualTarget(trial, input.jobId),
        request,
        manual,
        marks,
        null,
        now,
      );
      totalPence = priced.result.totalPence;
      goes = !priced.result.held && priced.result.canSend;
      // His pay is read off the version as written, at the labour share it was approved with.
      const trialVersion = goes ? await loadQuoteVersion(trial, priced.versionId) : null;
      if (trialVersion) payPence = payOf(trialVersion, 0);
      throw undo;
    });
  } catch (error) {
    if (error !== undo) throw error;
  }
  if (totalPence > input.limitPence) return { outcome: 'over_limit', totalPence };
  if (!goes) return { outcome: 'not_approved', totalPence };
  if (input.preview) return { outcome: 'previewed', totalPence, payPence };
  const made = await manualVersion(scope, target, request, manual, marks, null, now);
  if (made.result.held) return { outcome: 'not_approved', totalPence: made.result.totalPence };
  return { outcome: 'written', versionId: made.versionId, totalPence: made.result.totalPence, payPence };
}

/**
 * AI approval of a standing draft: Handy's price goes out now. The system approves it and its link is
 * queued through the quote-link sender and the one gate. A price under the contribution floor stays
 * a draft, on a job held or not: writing it gave the operator its `quote_economics` card, which
 * decides it. On a job nobody holds it goes only while a vetted handyman fits the job's trade,
 * accreditations and area (`eligibleForJob`): nobody is asked to place it, and the unsent-quote sweep
 * asks again as handymen join. A job a handyman already holds needs no such check: he does it at that
 * price and is asked nothing. True when it was sent.
 */
/** What asked for a picks approval, when a clock did: the decision record names its action from this. */
export type ApprovalSource = QuoteApprovalSource;

export async function priceDraft(
  scope: BusinessScope,
  jobId: string,
  versionId: string,
  now = new Date(),
  linkDelayMs: number | null = QUOTE_LINK_RETRY_DELAY_MS,
  source?: ApprovalSource,
) {
  const { pricing } = (await loadQuoteVersion(scope, versionId))!;
  const record = pricing as { marginCheckPassed?: boolean; economics?: { grandfathered?: boolean } };
  if (record.marginCheckPassed === false && record.economics?.grandfathered !== true) return false;
  // Her page's days are the eligible handymen's: with none, it would offer no day to book.
  if (!(await liveLeadPartyId(scope, jobId)) && !(await eligibleForJob(scope, jobId, now)).length)
    return false;
  return sendHandyPrice(scope, versionId, now, linkDelayMs, source);
}

/**
 * How long a queued quote link waits before it goes (and, once the first try is made, before its
 * retry). A desk turn that made the price sends it as its reply inside this wait, so the customer
 * reads the reply first and the quote follows; the queued copy is the backstop. Handy's own price
 * also waits its send wait (`quoteSendWaitEnds`), which queues a later send of its own.
 */
export const QUOTE_LINK_RETRY_DELAY_MS = 2 * 60_000;

/**
 * Customer picks: approve Handy's draft as the system and queue its price link (the quote-link
 * sender, through the one gate). Nothing happens to a version that is not a standing draft. A desk
 * turn that made the price sends it as its own reply once its send wait is over (`deliverQuoteNow`,
 * the founder, 26 Nov 2026; `quoteSendWaitEnds`); the queued send shares its key at the gate, so
 * whichever goes first is the one message.
 */
export async function sendHandyPrice(
  scope: BusinessScope,
  versionId: string,
  now = new Date(),
  linkDelayMs: number | null = QUOTE_LINK_RETRY_DELAY_MS,
  source?: ApprovalSource,
) {
  if (!(await approveForPicks(scope, versionId, now, source))) return false;
  // Null: the customer already holds the link, which now stands on this version; nothing is sent.
  if (linkDelayMs === null) return true;
  const version = (await loadQuoteVersion(scope, versionId))!;
  await enqueueJob(
    scope,
    {
      type: 'quote.send_link',
      payload: { jobId: version.jobId, quoteId: version.quoteId, versionId },
      dedupeKey: `quote.send_link:${versionId}`,
      // Waits, so a desk turn's own reply goes ahead of it.
      runAt: new Date(now.getTime() + linkDelayMs),
    },
    now,
  );
  return true;
}

// ---------------------------------------------------------------- approve or edit

export interface ApproveOrEditInput {
  /** The version on the screen. It must still be the one that stands. */
  versionId: string;
  /** Who is acting. Their roles are read from the record, not taken on trust. */
  byPartyId: string;
  /** The changes to the inputs (`QuoteEdit`), as received. Absent or empty approves the version as it stands. */
  edit?: unknown;
  /**
   * Lines of his extra work the handyman sends to the operator instead of offering them himself, by
   * key. Any one of them holds the result for the operator, however small. Ignored from the operator,
   * whose approval is the decision.
   */
  sentToOperator?: readonly string[];
  /**
   * Why a line's time is far from the usual time, by line key, as the handyman picked it. Carried on
   * the line's time-change event only; it changes no price and no decision.
   */
  timeReasons?: Readonly<Record<string, TimeChangeReason>>;
  /**
   * `extra_work`: a line found on site, the one thing a handyman may price. It is offered for the
   * customer to accept, and the quote that stands is not replaced. When he sends a line to the
   * operator it is held instead, and the customer is not asked. Absent, the operator's edit of the
   * quote itself.
   *
   * EXTRA_WORK: a new on-site line is measured from the minutes he stepped. The job-total envelope
   * does not apply. The time on any line is his to set.
   */
  kind?: 'quote_edit' | 'extra_work';
}

export interface QuoteDecision {
  quoteId: string;
  jobId: string;
  /** The version that resulted: the same one when it was approved as it stood, a new one otherwise. */
  versionId: string;
  versionNo: number;
  /** `approved` may go to the customer; `offered` is extra work waiting for them; `held` waits for the operator. */
  status: 'approved' | 'held' | 'offered';
  envelope: EnvelopeResult;
  totalPence: number;
  depositPence: number;
}

/** Who may approve this job's quote, and as what. The operator's authority covers every job; a handyman's only his own. */
async function authorise(scope: BusinessScope, partyId: string, jobId: string): Promise<Editor> {
  const principal = isUuid(partyId) ? await loadPrincipal(scope, partyId) : null;
  if (!principal) throw new PermissionDeniedError(partyId, 'jobs.report_progress');
  if (can(principal, 'approvals.decide')) return 'operator';
  if (can(principal, 'jobs.report_progress')) {
    const [lead] = await scope.tx
      .select({ id: assignments.id })
      .from(assignments)
      .where(
        and(
          eq(assignments.businessId, scope.businessId),
          eq(assignments.jobId, jobId),
          eq(assignments.contractorPartyId, partyId),
          eq(assignments.role, 'lead'),
          isNull(assignments.releasedAt),
        ),
      );
    if (lead) return 'handyman';
  }
  throw new PermissionDeniedError(partyId, 'jobs.report_progress');
}

const baseLinesOf = (version: QuoteVersionView): BaseLine[] =>
  version.lines.map((l) => ({
    lineKey: l.lineKey,
    description: l.description,
    category: l.category,
    priceBasis: l.priceBasis,
    skuId: l.skuId,
    unitCount: l.unitCount,
    selectedTier: l.selectedTier,
    fixedTier: l.fixedTier,
    minutes: l.minutes,
    aiMinutes: l.aiMinutes,
    minutesLow: l.minutesLow,
    minutesHigh: l.minutesHigh,
    allowanceMinutes: l.allowanceMinutes,
    timeSource: l.timeSource,
    confidence: l.confidence,
    checkThis: l.checkThis,
    checkReason: l.checkReason,
    flags: l.flags,
    assumptions: l.assumptions as string[],
    notIncluded: l.notIncluded as string[],
    scopeSteps: Array.isArray(l.scopeSteps) ? (l.scopeSteps as string[]) : [],
    subcategories: l.subcategories,
    unresolved: l.unresolved,
    aiLabourPence: l.aiLabourPence,
    labourPence: l.labourPence,
    materials: l.materials,
  }));

/** A receipt on this version, flagged for Ben once the version can reach the customer. */
async function flagReceiptsOnVersion(
  scope: BusinessScope,
  versionId: string,
  jobId: string,
  by: Actor,
): Promise<void> {
  const rows = await scope.tx
    .select({ documentId: quoteLineMaterials.receiptDocumentId })
    .from(quoteLineMaterials)
    .innerJoin(
      quoteLines,
      and(
        eq(quoteLines.businessId, quoteLineMaterials.businessId),
        eq(quoteLines.id, quoteLineMaterials.quoteLineId),
      ),
    )
    .where(
      and(
        eq(quoteLineMaterials.businessId, scope.businessId),
        eq(quoteLines.quoteVersionId, versionId),
        eq(quoteLineMaterials.source, 'receipt'),
      ),
    );
  for (const row of rows) {
    if (row.documentId) await raiseReceiptToCheck(scope, { jobId, documentId: row.documentId, by });
  }
}

/** A time that moved on this version, measured from the version it was edited from, for calibration. */
async function recordAdjustments(
  scope: BusinessScope,
  input: {
    jobId: string;
    versionId: string;
    actor: Actor;
    settings: PricingSettings;
    base: readonly BaseLine[];
    lines: readonly PlannedLine[];
    reasons?: Readonly<Record<string, TimeChangeReason>> | undefined;
  },
) {
  const before = new Map(input.base.map((line) => [line.lineKey, line.minutes]));
  for (const line of input.lines) {
    const aiMinutes = line.facts.aiMinutes;
    if (aiMinutes == null) continue;
    const previous = before.get(line.facts.lineKey) ?? aiMinutes;
    if (line.facts.minutes === previous) continue;
    const id = randomUUID();
    const stepMinutes = stepMinutesFor(aiMinutes, input.settings.timeSteps);
    const reason = Object.hasOwn(input.reasons ?? {}, line.facts.lineKey)
      ? input.reasons?.[line.facts.lineKey]
      : undefined;
    await scope.tx.insert(estimateAdjustments).values({
      id,
      businessId: scope.businessId,
      jobId: input.jobId,
      quoteVersionId: input.versionId,
      lineKey: line.facts.lineKey,
      category: line.reprice.category,
      aiMinutes,
      minutes: line.facts.minutes,
      stepMinutes,
    });
    await appendEvent(scope, {
      type: 'quote.estimate_adjusted',
      actor: input.actor,
      subjectId: id,
      payload: {
        jobId: input.jobId,
        quoteVersionId: input.versionId,
        lineKey: line.facts.lineKey,
        category: line.reprice.category,
        aiMinutes,
        minutes: line.facts.minutes,
        stepMinutes,
        ...(reason ? { reason } : {}),
      },
      idempotencyKey: `quote.estimate_adjusted:${id}`,
      jobId: input.jobId,
    });
  }
}

/** Receipt and price photos already on this job. Loaded once, before any version is written. */
async function receiptIds(scope: BusinessScope, jobId: string): Promise<Set<string>> {
  const rows = await scope.tx
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        eq(documents.jobId, jobId),
        inArray(documents.kind, ['receipt', 'price_photo']),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

/** An edit priced by the engine, and what deciding it would do. Nothing is written. */
interface PricedEdit {
  base: QuoteVersionView;
  editor: Editor;
  by: Actor;
  settings: PricingSettings;
  baseLines: BaseLine[];
  record: z.infer<typeof PricingRecord>;
  batchDiscountPercent: number;
  plan: EditPlan;
  totals: PricedTotals;
  envelope: EnvelopeResult;
  pricedFor: Actor | null;
  preservedLines: QuoteLineView[];
  alternatives: AlternativeToWrite[];
  /** The plan's lines and the open either-or options: every line a time is set on. */
  timedLines: PlannedLine[];
}

/**
 * Price an edit of the version that stands, for `approveOrEditQuote` and found work: the checks, the
 * plan, the engine and the envelope. It reads and never writes.
 */
async function priceEdit(
  scope: BusinessScope,
  input: ApproveOrEditInput,
  heldApproval = false,
  found?: FoundLines,
): Promise<PricedEdit> {
  const base = await loadDecisionVersion(scope, input.versionId);
  // Handy's price for found work is nobody's edit: no person is authorised by it.
  const handys = !!found && !found.byPartyId;
  const editor = handys ? 'operator' : await authorise(scope, input.byPartyId, base.jobId);
  if (found && editor !== 'operator') throw new PermissionDeniedError(input.byPartyId, 'approvals.decide');
  await assertQuoteScopeCurrent(scope, base);
  // Only Handy and the operator price a quote: a handyman prices the extra work he finds, no more.
  if (editor === 'handyman' && input.kind !== 'extra_work')
    throw new PermissionDeniedError(input.byPartyId, 'approvals.decide');
  if (editor !== 'operator' && awaitsRelease(base))
    throw new QuoteEditRejectedError(['Ben is checking this price before it goes.']);
  if (base.status === 'draft' && base.clarification != null)
    throw new QuoteEditRejectedError(['This draft is waiting for a redraft.']);
  if (
    base.status !== 'draft' &&
    base.status !== 'approved' &&
    base.status !== 'revision' &&
    !(heldApproval && base.status === 'held' && editor === 'operator')
  )
    throw new StaleQuoteVersionError(base.id, base.status, 'the version that stands');
  // A revision is his to approve only while the quote it revises is not yet booked: once the
  // customer has booked that quote, the revision would replace a price she paid (`withdrawRevision`).
  // The job's row is locked as her payment locks it, so the two cannot both go through.
  if (base.status === 'revision') {
    const [job] = await scope.tx
      .select({ stage: jobs.stage })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, base.jobId)))
      .for('update');
    if (!job || !STAGES_BEFORE_ACCEPTANCE.includes(job.stage))
      throw new StaleQuoteVersionError(base.id, 'superseded', 'a revision of a quote not yet booked');
  }
  const by = handys ? QUOTE_AGENT : partyActor(input.byPartyId);
  const { settings } = await loadPricingSettings(scope);

  const removed = new Set(found?.removeLineKeys ?? []);
  if (
    [...removed].some((key) => !base.lines.some((line) => line.lineKey === key && line.status !== 'declined'))
  )
    throw new QuoteEditRejectedError(['A line to take off is not work on this job.']);
  const baseLines = baseLinesOf(base);
  const answered = base.lines.filter((line) => line.status === 'accepted' || line.status === 'declined');
  // Found work may take an agreed line off. Every other answered line stands as it was agreed.
  const preservedLines = answered.filter((line) => !removed.has(line.lineKey));
  // An open either-or option is timed and checked like any line. Extra work, and an edit once the
  // customer has answered, leave it behind, so it is no longer there to change.
  const extra = input.kind === 'extra_work';
  const openOptions = preservedLines.length || extra ? [] : openOptionsBeside(base, base.lines);
  const optionLines = baseLinesOf({ ...base, lines: openOptions.map(({ option }) => option) });
  const optionKeys = new Set(optionLines.map((line) => line.lineKey));
  const checked = validateQuoteEdit(
    input.edit,
    baseLines.map((l) => l.lineKey),
    [...optionKeys],
  );
  if (!checked.ok) throw new QuoteEditRejectedError(checked.errors);
  if (
    checked.edit.lines.some(
      (edit) => (edit.remove || edit.materials) && answered.some((line) => line.lineKey === edit.lineKey),
    )
  )
    throw new QuoteEditRejectedError([
      'Answered lines cannot be removed or have their materials changed. Add the extra work as a new line.',
    ]);
  const [paid] = await scope.tx
    .select({ invoiceId: invoices.id, lines: invoices.lines, arrival: checkouts.arrival })
    .from(checkouts)
    .innerJoin(
      invoices,
      and(eq(invoices.businessId, checkouts.businessId), eq(invoices.id, checkouts.invoiceId)),
    )
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.quoteVersionId, base.id),
        eq(checkouts.status, 'paid'),
      ),
    );
  if (paid) {
    const takenOff = new Set(
      (await linesTakenOffByHand(scope, paid.invoiceId)).map((part) => `${part.lineKey}:${part.kind}`),
    );
    // Fees and lines staff added sit after the quote's lines and stay on the invoice beside any revision;
    // a removal whose quote line is not known would otherwise read one of them as an agreed line's charge.
    const quoteCharges = paid.lines.filter((line) => !keptBeyondQuote(line));
    let position = 0;
    for (const line of answered) {
      if (line.status === 'declined') continue;
      // A window a move into an evening ended is no longer on the invoice, so it no longer counts in the job's total:
      // the version this edit writes carries it at nothing, and the version it came from keeps its sold price.
      if (paid.arrival?.kind !== 'window' && serviceOptionOfLine(line) === 'arrival_window') {
        line.labourPence = 0;
        line.materialsPence = 0;
        line.adjustmentPence = 0;
        line.linePence = 0;
        continue;
      }
      // A part staff took off by hand has no invoice line, so reading on would price this line with the
      // next one's; it is charged nothing here, and the margin check and the invoice, which leave it off
      // by its key, take nothing more off.
      const count = pricedLinesOfQuote([line]).filter(
        (part) => !takenOff.has(`${line.lineKey}:${part.kind}`),
      ).length;
      const charged = quoteCharges.slice(position, position + count);
      const gross = charged.reduce((sum, part) => sum + part.grossPence, 0);
      line.materialsPence = charged
        .filter((part) => part.kind === 'materials')
        .reduce((sum, part) => sum + part.grossPence, 0);
      line.adjustmentPence = gross - line.labourPence - line.materialsPence;
      line.linePence = gross;
      position += count;
    }
  }
  // The handyman checking his quote changes times and materials only (PRD requirement 17).
  if (editor === 'handyman' && input.kind !== 'extra_work') {
    const limits = handymanEditLimits(checked.edit, [...baseLines, ...optionLines]);
    if (limits.length) throw new QuoteEditRejectedError(limits);
  }
  const record = PricingRecord.parse(base.pricing);
  if (record.emergencyRate && paid) {
    record.emergencyMinimum = emergencyMinimumForLines(
      answered.filter((line) => line.status !== 'declined'),
      record.emergencyRate.minimumChargePence,
    );
  }
  const previousMinimum = { ...record.emergencyMinimum };
  const keptMinimum = preservedLines
    .filter((line) => line.status !== 'declined')
    .reduce((sum, line) => sum + (previousMinimum[line.lineKey] ?? 0), 0);

  const lead = await liveLeadPartyId(scope, base.jobId);
  const pricedFor = lead ? partyActor(lead) : null;
  const reassigned = record.engine === 'rate_card' && base.pricedFor !== pricedFor;
  if (reassigned) {
    const basis = await payBasisFor(scope, lead);
    // At Handy's price card the price stays: only his pay moves to the new handyman's basis (C5a).
    // A version priced before the price card was priced at its handyman's card, and still is.
    if (record.factorBasis) {
      record.payRateCard = basis.kind === 'rate_card' ? basis.card : undefined;
      record.payTiers = basis.kind === 'tiers' ? basis.tiers : undefined;
      record.payRateCardRef = basis.ref;
    } else {
      const rate = await rateCardFor(scope, lead);
      record.rateCard = {
        hourlyPence: rate.hourlyPence,
        minimumChargePence: rate.minimumChargePence,
        materialsMarkupBps: rate.materialsMarkupBps,
      };
    }
  }
  const batchDiscountPercent = record.batchDiscountPercent ?? base.batchDiscountPercent;
  const receipts = await receiptIds(scope, base.jobId);
  const skuLookup = await loadSkuLookup(scope);
  const planned = (lines: readonly BaseLine[], edits: QuoteEdit['lines']) =>
    planEdit(
      lines,
      { lines: edits },
      {
        skuLookup,
        editor,
        scheduledDate: record.scheduledDate,
        hasReceipt: (documentId) => receipts.has(documentId),
      },
    ).catch((error: unknown) => {
      // A material or a service that is not on the price list, or a receipt that is not on the job, is the edit's fault.
      if (
        error instanceof UnknownMaterialError ||
        error instanceof SkuResolutionError ||
        error instanceof UnknownReceiptError
      )
        throw new QuoteEditRejectedError([error.message]);
      throw error;
    });
  const plan = await planned(
    baseLines,
    checked.edit.lines.filter((line) => !optionKeys.has(line.lineKey)),
  );
  const optionPlan = await planned(
    optionLines,
    checked.edit.lines.filter((line) => optionKeys.has(line.lineKey)),
  );
  for (const line of found?.lines ?? []) {
    if (baseLines.some((old) => old.lineKey === line.lineKey))
      throw new QuoteEditRejectedError(['Extra work adds lines. It never changes the ones that stand.']);
    plan.lines.push(foundLine(line, await draftMaterials(line, skuLookup), !handys));
    plan.changed = true;
  }

  if (removed.size) {
    plan.lines = plan.lines.filter((line) => !removed.has(line.facts.lineKey));
    plan.changed = true;
    if (!plan.lines.length) throw new QuoteEditRejectedError(['A job keeps at least one line.']);
  }

  if (optionPlan.changed || reassigned || heldApproval) plan.changed = true;

  // Extra work found on site needs the line that was found. Approving the quote as it stands is the other path.
  if (extra && !plan.changed) throw new QuoteEditRejectedError(['Extra work needs the line that was found.']);
  // A new on-site line has no AI estimate. It is measured from the minutes he stepped, so the time
  // band holds it by construction. An existing line keeps the estimate it was priced from.
  if (extra) {
    for (const line of plan.lines) {
      if (line.facts.aiMinutes == null) line.facts.aiMinutes = line.facts.minutes;
    }
  }

  // A line's time on its extras is priced apart (a TV mount's), and the record alone holds it, for a
  // counted line and for an either-or option alike.
  const recorded = record.factorBasis as PriceFactorBasis | undefined;
  const recordedLines = [
    ...(recorded?.lines ?? []),
    ...(recorded?.alternatives ?? []).map((alternative) => alternative.line),
  ];
  const asRateLine = ({ reprice: line }: PlannedLine) => {
    const was = recordedLines.find(
      (priced) => priced.key === line.lineId && priced.category === line.category,
    );
    const extraMinutes =
      found?.lines.find((added) => added.lineKey === line.lineId)?.extraMinutes ?? was?.extraMinutes;
    // A price Ben typed holds for its job, while it still covers the parts the job now carries.
    const typed = was?.typedPricePence;
    const card = record.factorBasis?.card;
    const holds =
      typed != null && !!card && typed >= lineMaterialsAtMarkup(line.materials, card.materialsMarkupBps);
    return {
      lineId: line.lineId,
      description: line.description,
      category: line.category,
      minutes: line.timeEstimateMinutes,
      ...(extraMinutes ? { extraMinutes } : {}),
      ...(holds ? { typedPricePence: typed } : {}),
      materials: line.materials,
    };
  };

  // A rate-card version uses its assignee’s card; anything else uses the engine.
  const toPrice = preservedLines.length
    ? plan.lines.filter((line) => !preservedLines.some((old) => old.lineKey === line.facts.lineKey))
    : plan.lines;
  const pricingLines = record.factorBasis || toPrice.length ? toPrice : plan.lines;
  const totals =
    record.engine === 'rate_card' && (record.factorBasis || record.rateCard)
      ? priceLinesAtPriceCard(
          pricingLines.map(asRateLine),
          record.factorBasis?.card ?? priceCardOfRateCard(record.rateCard!),
          record.factorBasis
            ? { config: record.factorBasis.config, inputs: record.factorBasis.inputs }
            : LEGACY_RATE_CARD_FACTORS,
        )
      : reprice(
          {
            lines: pricingLines.map((l) => l.reprice),
            signals: record.signals,
            ...(record.emergencyRate
              ? {
                  emergencyRate: {
                    ...record.emergencyRate,
                    minimumChargePence: Math.max(
                      0,
                      record.emergencyRate.minimumChargePence -
                        preservedLines
                          .filter((line) => line.status !== 'declined')
                          .reduce(
                            (sum, line) => sum + line.labourPence + (previousMinimum[line.lineKey] ?? 0),
                            0,
                          ),
                    ),
                  },
                }
              : {}),
            batchDiscountPercent,
            ...(record.batchDiscountReasoning
              ? { batchDiscountReasoning: record.batchDiscountReasoning }
              : {}),
            ...(record.visitCount != null ? { visitCount: record.visitCount } : {}),
            ...(record.travelDistanceMiles != null
              ? { travelDistanceMiles: record.travelDistanceMiles }
              : {}),
          },
          settings,
        );
  if (record.emergencyRate) {
    record.emergencyMinimum = Object.fromEntries(
      totals.lineItems.map((line) => [line.lineId, line.adjustmentPence]),
    );
    for (const line of totals.lineItems) {
      const old = base.lines.find((candidate) => candidate.lineKey === line.lineId);
      if (!old || preservedLines.some((candidate) => candidate.lineKey === line.lineId)) continue;
      const adjustment = old.adjustmentPence - (previousMinimum[line.lineId] ?? 0);
      line.adjustmentPence += adjustment;
      totals.finalPricePence += adjustment;
    }
  }
  if (preservedLines.length) {
    const originals = new Map(preservedLines.map((line) => [line.lineKey, line]));
    const priced = new Map(totals.lineItems.map((line) => [line.lineId, line]));
    if (record.emergencyRate && toPrice.length) {
      const credit = Math.min(totals.subtotalPence, Math.max(0, keptMinimum));
      const shares = allocateBucketsToLines(
        credit,
        totals.lineItems.map((line) => line.guardedPricePence),
      );
      totals.lineItems.forEach((line, i) => {
        line.adjustmentPence -= shares[i]!;
        record.emergencyMinimum[line.lineId] = (record.emergencyMinimum[line.lineId] ?? 0) - shares[i]!;
      });
      totals.finalPricePence -= credit;
    }
    if (record.emergencyRate) {
      for (const line of preservedLines)
        record.emergencyMinimum[line.lineKey] = previousMinimum[line.lineKey] ?? 0;
    }
    const extraTotal = toPrice.length ? totals.finalPricePence : 0;
    totals.lineItems = plan.lines.map((line) => {
      const old = originals.get(line.facts.lineKey);
      if (!old) return priced.get(line.facts.lineKey)!;
      return {
        lineId: old.lineKey,
        description: old.description,
        category: old.category,
        pricingModel: 'time' as const,
        priceBasis: old.priceBasis,
        timeEstimateMinutes: old.minutes,
        referencePricePence: old.referencePence,
        suggestedPricePence: old.suggestedPence,
        guardedPricePence: old.labourPence,
        floorPence: old.floorPence,
        ceilingPence: old.ceilingPence,
        adjustmentFactors: [],
        materials: old.materials,
        materialsCostPence: old.materialsCostPence,
        materialsWithMarginPence: old.materialsPence,
        requiresMaterialCollection: old.requiresMaterialCollection,
        fixedTier: old.fixedTier,
        sku: null,
        adjustmentPence: old.adjustmentPence,
      };
    });
    const kept = preservedLines.filter((line) => line.status !== 'declined');
    if ('factorBasis' in totals && record.factorBasis) {
      const factored = totals as RateCardTotals;
      const basis = {
        ...factored.factorBasis,
        lineOrder: totals.lineItems.map((line) => line.lineId),
        adjustments: kept.map((line) => ({
          name: 'carried_forward' as const,
          version: 1,
          priorVersionId: base.id,
          lineKey: line.lineKey,
          amountPence: line.linePence,
        })),
      };
      const pricing = pricingWithAdjustments({ factors: factored.factors }, basis);
      factored.factorBasis = basis;
      factored.factors = pricing.factors as RateCardTotals['factors'];
    }

    totals.finalPricePence = extraTotal + kept.reduce((sum, line) => sum + line.linePence, 0);
    totals.subtotalPence =
      (toPrice.length ? totals.subtotalPence : 0) + kept.reduce((sum, line) => sum + line.labourPence, 0);
    totals.totalMaterialsWithMarginPence =
      (toPrice.length ? totals.totalMaterialsWithMarginPence : 0) +
      kept.reduce((sum, line) => sum + line.materialsPence, 0);
  }
  // An open either-or option goes on being offered beside the line it would replace, priced under the
  // same inputs; it goes when it, or that line, is removed.
  const open = openOptions.flatMap(({ option, at }) => {
    const timed = optionPlan.lines.find((line) => line.facts.lineKey === option.lineKey);
    const insteadOf = base.lines[at]!.lineKey;
    return timed && plan.lines.some((line) => line.facts.lineKey === insteadOf)
      ? [{ option, timed, insteadOf }]
      : [];
  });
  const alternatives: AlternativeToWrite[] = [];
  if (open.length && 'factorBasis' in totals && record.factorBasis) {
    const factored = totals as RateCardTotals;
    for (const { option, timed, insteadOf } of open) {
      const withOption = priceLinesAtPriceCard(
        pricingLines.map((line) => asRateLine(line.facts.lineKey === insteadOf ? timed : line)),
        record.factorBasis.card,
        { config: record.factorBasis.config, inputs: record.factorBasis.inputs },
      );
      alternatives.push({
        priced: withOption.lineItems.find((line) => line.lineId === option.lineKey)!,
        facts: timed.facts,
        insteadOf,
        eitherOr: option.eitherOr!,
      });
      factored.factorBasis = {
        ...factored.factorBasis,
        alternatives: [
          ...(factored.factorBasis.alternatives ?? []),
          {
            replaces: insteadOf,
            line: withOption.factorBasis.lines.find((line) => line.key === option.lineKey)!,
          },
        ],
      };
    }
  }
  // Handy's own lines keep what he priced them at, as a drafted line does.
  for (const line of found && !found.byPartyId ? plan.lines : []) {
    if (found!.lines.some((added) => added.lineKey === line.facts.lineKey))
      line.facts.aiLabourPence =
        totals.lineItems.find((priced) => priced.lineId === line.facts.lineKey)?.guardedPricePence ?? null;
  }
  // Every line he times, the options he is shown among them.
  const timedLines = [...plan.lines, ...open.map(({ timed }) => timed)];
  const economicsVatRate = await vatRateFor(scope, settings);
  const previewLines: EconomicsLine[] = totals.lineItems
    .filter((line) => !preservedLines.some((old) => old.lineKey === line.lineId && old.status === 'declined'))
    .map((line) => ({
      category: line.category,
      minutes:
        plan.lines.find((p) => p.facts.lineKey === line.lineId)?.facts.minutes ?? line.timeEstimateMinutes,
      allowanceMinutes: plan.lines.find((p) => p.facts.lineKey === line.lineId)?.facts.allowanceMinutes ?? 0,
      labourPence: line.guardedPricePence,
      materialsPence: line.materialsWithMarginPence,
      adjustmentPence: line.adjustmentPence,
      materials: line.materials,
      flags: plan.lines.find((p) => p.facts.lineKey === line.lineId)?.facts.flags,
      vatRateBps: preservedLines.find((old) => old.lineKey === line.lineId)?.vatRateBps ?? economicsVatRate,
      lineKey: line.lineId,
    }));
  const grandfathered =
    preservedLines.length > 0 &&
    plan.lines.every((line) => preservedLines.some((old) => old.lineKey === line.facts.lineKey));
  const economicContext = await loadEconomicsContext(
    scope,
    record,
    preservedLines.length || found
      ? (base.pricing as { handymanLabourSharePercent: number }).handymanLabourSharePercent
      : settings.handymanLabourSharePercent,
    base.jobId,
    base.id,
    pricedFor,
    grandfathered,
  );
  if (base.status === 'draft' && !preservedLines.length)
    recoverDraftDiscount(
      economicContext,
      totals,
      previewLines,
      record,
      base.id,
      await quotePaymentTerms(scope, record),
    );
  const checkedEconomics = await prepareEconomics(
    economicContext,
    previewLines,
    null,
    await quotePaymentTerms(scope, record),
    base.status === 'draft',
  );
  totals.guardrails.marginCheckPassed = checkedEconomics.outcomes.every((basis) => basis.passed);
  record.economics = { ...checkedEconomics, grandfathered };
  // A new price waits for the desk. Frozen prices/pay continue, with the shortfall visible.
  if (!totals.guardrails.marginCheckPassed && grandfathered)
    await raiseQuoteEconomics(
      scope,
      new QuoteEconomicsError(
        base.jobId,
        base.id,
        checkedEconomics.outcomes.find((basis) => !basis.passed)!,
      ),
    );
  const sent = new Set(editor === 'handyman' ? (input.sentToOperator ?? []) : []);
  const unknown = [...sent].filter((key) => !timedLines.some((l) => l.facts.lineKey === key));
  if (unknown.length) throw new QuoteEditRejectedError(['A line sent to Ben is not on this quote.']);
  const envelope = checkEnvelope({
    lines: timedLines.map((l) => ({
      lineKey: l.facts.lineKey,
      aiMinutes: l.facts.aiMinutes,
      minutes: l.facts.minutes,
      ...(sent.has(l.facts.lineKey) ? { sentToOperator: true } : {}),
    })),
  });
  return {
    base,
    editor,
    by,
    settings,
    baseLines: [...baseLines, ...optionLines],
    record,
    batchDiscountPercent,
    plan,
    timedLines,
    totals,
    envelope,
    preservedLines,
    alternatives,
    pricedFor: record.engine === 'rate_card' ? pricedFor : (base.pricedFor as Actor | null),
  };
}

/** What deciding a priced edit does: approved, offered to the customer, or held for the operator. */
function decisionOf(input: ApproveOrEditInput, envelope: EnvelopeResult) {
  const extra = input.kind === 'extra_work';
  // Extra work never replaces the quote that stands, not even when the operator proposes it.
  // Only the operator changes the quote itself (`priceEdit`), and what they approve is approved.
  const approves = !extra;
  const written: 'approved' | 'held' | 'offered' = !extra
    ? 'approved'
    : envelope.check === 'inside'
      ? 'offered'
      : 'held';
  return { extra, approves, written };
}

/**
 * The operator approves the quote, or changes its inputs and approves the result, on any job: what
 * the operator approves is approved wherever it sits. The engine recalculates; nobody sets a
 * customer price.
 *
 * The assigned handyman may only add extra work he finds on site (`kind: 'extra_work'`). The engine
 * prices it: inside the envelope it is offered to the customer, outside it is held for the operator
 * and raised on Ben's queue. The quote that stands goes on standing. Anything else from him is
 * refused: Handy and the operator price a quote.
 */
export async function approveOrEditQuote(
  db: Database,
  context: BusinessContext,
  input: ApproveOrEditInput,
  now: Date = new Date(),
): Promise<QuoteDecision> {
  return withQuoteEconomics(db, context, (scope) => approveOrEditInScope(scope, input, now));
}

/** A change to a price held for review leaves a draft, which no other decision does. */
type SystemDraftDecision = Omit<QuoteDecision, 'status'> & { status: 'draft' };

async function approveOrEditInScope(
  scope: BusinessScope,
  input: ApproveOrEditInput,
  now: Date,
  heldApproval: boolean,
  asSystemDraft: true,
): Promise<SystemDraftDecision>;
async function approveOrEditInScope(
  scope: BusinessScope,
  input: ApproveOrEditInput,
  now: Date,
  heldApproval?: boolean,
  asSystemDraft?: false,
  found?: FoundLines,
): Promise<QuoteDecision>;
async function approveOrEditInScope(
  scope: BusinessScope,
  input: ApproveOrEditInput,
  now: Date,
  heldApproval = false,
  // A change to a price held for review: the result stays the system's draft (`reviseHeldPrice`).
  asSystemDraft = false,
  found?: FoundLines,
): Promise<QuoteDecision | SystemDraftDecision> {
  const {
    base,
    editor,
    by,
    settings,
    baseLines,
    record,
    batchDiscountPercent,
    plan,
    timedLines,
    totals,
    envelope,
    pricedFor,
    preservedLines,
    alternatives,
  } = await priceEdit(scope, input, heldApproval, found);
  const handys = !!found && !found.byPartyId;
  const failedNewMoney =
    !totals.guardrails.marginCheckPassed &&
    (record.economics as { grandfathered?: boolean } | null)?.grandfathered !== true;
  if (heldApproval && failedNewMoney)
    throw new QuoteEconomicsError(
      base.jobId,
      base.id,
      (record.economics as PreparedEconomics).outcomes.find((basis) => !basis.passed)!,
    );
  const { extra, approves, written } = failedNewMoney
    ? {
        extra: input.kind === 'extra_work',
        approves: false,
        written: 'held' as const,
      }
    : heldApproval
      ? {
          extra: input.kind === 'extra_work',
          approves: input.kind !== 'extra_work',
          written: input.kind === 'extra_work' ? ('offered' as const) : ('approved' as const),
        }
      : handys
        ? { extra: true, approves: false, written: 'held' as const }
        : decisionOf(input, envelope);

  if ((asSystemDraft || (found && !handys)) && failedNewMoney)
    throw new QuoteEditRejectedError(['With these changes the price no longer covers its costs.']);
  if (asSystemDraft && !plan.changed)
    return {
      quoteId: base.quoteId,
      jobId: base.jobId,
      versionId: base.id,
      versionNo: base.versionNo,
      status: 'draft',
      envelope,
      totalPence: base.totalPence,
      depositPence: base.depositPence,
    };
  // Nothing changed and the operator approves: the version that stands is approved as it stands.
  if (!plan.changed && approves) {
    const approvedOptions = flexOptionsOf(base.flexOptions);
    const finalShare = preservedLines.length
      ? (base.pricing as { handymanLabourSharePercent: number }).handymanLabourSharePercent
      : settings.handymanLabourSharePercent;
    const economics = await checkStoredEconomics(
      scope,
      base,
      approvedOptions,
      base.status === 'draft' || base.status === 'revision',
      finalShare,
    );
    if (base.status === 'approved')
      throw new QuoteEditRejectedError(['Nothing was changed, and this version is already approved.']);
    // An approved revision replaces the version approved before it: its link closes, and a payment
    // part way through on it stops (`supersede`).
    if (base.status === 'revision') {
      const { current } = await liveVersions(scope, base.quoteId);
      if (current)
        await supersede(scope, current, { versionId: base.id, actor: by, jobId: base.jobId, at: now });
    }
    await clearQuoteEconomics(scope, base.jobId, base.id, by);
    if (awaitsRelease(base)) await clearReview(scope, base.jobId, by, 'approved');
    await scope.tx
      .update(quoteVersions)
      .set({
        status: 'approved',
        approvedBy: by,
        approvedAt: now,
        flexOptions: approvedOptions,
        pricing: {
          ...(base.pricing as Record<string, unknown>),
          economics,
          marginCheckPassed: true,
          handymanLabourSharePercent: finalShare,
        },
        envelopeCheck: envelope.check,
        envelopeBreaches: envelope.breaches,
      })
      .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, base.id)));
    await appendEvent(scope, {
      type: 'quote.version_approved',
      actor: by,
      subjectId: base.id,
      payload: {
        quoteId: base.quoteId,
        versionNo: base.versionNo,
        totalPence: base.totalPence,
        depositPence: base.depositPence,
        envelope: envelope.check,
      },
      idempotencyKey: `quote.version_approved:${base.id}`,
      jobId: base.jobId,
    });
    await markLinesApproved(scope, base.id, by, base.jobId);
    await reviewSkuDraft(scope, base, 'approved', by, now);
    await reviseAgreedPay(scope, {
      jobId: base.jobId,
      quoteVersionId: base.id,
      by,
      at: now,
      firstOnly: true,
    });
    const { held } = await liveVersions(scope, base.quoteId);
    if (held) {
      await supersede(scope, held, { versionId: base.id, actor: by, jobId: base.jobId });
    }
    await flagReceiptsOnVersion(scope, base.id, base.jobId, by);
    return {
      quoteId: base.quoteId,
      jobId: base.jobId,
      versionId: base.id,
      versionNo: base.versionNo,
      status: 'approved',
      envelope,
      totalPence: base.totalPence,
      depositPence: base.depositPence,
    };
  }

  // Otherwise the result is a new version: approved, offered to the customer, or held for the operator.
  const versionId = randomUUID();
  const live = await liveVersions(scope, base.quoteId);
  // A held version or an offer that was waiting is replaced by this one. The version that stood is
  // replaced only by one that is approved. Extra work leaves it standing until the customer accepts.
  if (live.held && (live.held.id !== base.id || !approves))
    await supersede(scope, live.held, { versionId, actor: by, jobId: base.jobId, at: now });
  if (live.offered)
    await supersede(scope, live.offered, { versionId, actor: by, jobId: base.jobId, at: now });
  if (approves) {
    await supersede(scope, base, { versionId, actor: by, jobId: base.jobId, at: now });
    if (live.current && live.current.id !== base.id)
      await supersede(scope, live.current, { versionId, actor: by, jobId: base.jobId, at: now });
    // A revision still waiting was drafted from the version this one replaces.
    if (live.revision && live.revision.id !== base.id)
      await supersede(scope, live.revision, { versionId, actor: by, jobId: base.jobId, at: now });
  }
  const versionNo = await nextVersionNo(scope, base.quoteId);
  const depositPence = depositFor(
    totals.finalPricePence,
    totals.totalMaterialsWithMarginPence,
    settings.depositPercent,
  );
  const priced = new Map(totals.lineItems.map((l) => [l.lineId, l]));
  await writeVersion(scope, {
    id: versionId,
    preservedLines,
    handymanLabourSharePercent:
      preservedLines.length || found
        ? (base.pricing as { handymanLabourSharePercent: number }).handymanLabourSharePercent
        : undefined,
    quoteId: base.quoteId,
    jobId: base.jobId,
    versionNo,
    status: asSystemDraft ? 'draft' : written,
    supersedesVersionId: base.id,
    scopeVersion: base.scopeVersion,
    createdBy: by,
    at: now,
    // A held version has nobody behind it until it is sent or decided. Extra work a handyman offers
    // is approved by the system: he never approves a price.
    approvedBy:
      written === 'held' || asSystemDraft ? null : extra && editor === 'handyman' ? EXTRA_APPROVER : by,
    envelope,
    engineTotalPence: base.engineTotalPence,
    totals,
    depositPence,
    band: null,
    pricing: {
      ...record,
      batchDiscountPercent,
      adjustments: totals.guardrails.adjustments,
      ...(totals.priceBuckets ? { priceBuckets: totals.priceBuckets } : {}),
      ...('factorBasis' in totals && record.factorBasis
        ? { factors: (totals as RateCardTotals).factors, factorBasis: (totals as RateCardTotals).factorBasis }
        : {}),
      editedBy: handys ? 'handy' : editor,
      extraWork: extra,
      ...(found ? { foundWork: true, surveyNeeded: !!found.surveyNeeded } : {}),
    },
    messaging: base.messaging as QuoteMessaging | null,
    vatRateBps: await vatRateFor(scope, settings),
    lines: plan.lines.map((l) => ({ priced: priced.get(l.facts.lineKey) as PricedLine, facts: l.facts })),
    alternatives,
    pricedFor,
    idempotencyKey: `quote.edit:${base.id}:v${versionNo}`,
  });
  await recordAdjustments(scope, {
    jobId: base.jobId,
    versionId,
    actor: by,
    settings,
    base: baseLines,
    lines: timedLines,
    reasons: editor === 'handyman' ? input.timeReasons : undefined,
  });
  // Found work has its own card for the operator, raised by whoever asked for its price.
  if (written === 'held' && !found) {
    const breach = envelope.breaches[0];
    if (breach) {
      const line = timedLines.find((item) => item.facts.lineKey === breach.lineKey);
      await raiseOutsideGuardrails(scope, {
        jobId: base.jobId,
        versionId,
        handymanPartyId: input.byPartyId,
        // A line he sent over keeps its own estimate on the card; a line nothing estimated has none.
        estimatedMinutes: breach.kind === 'sent_to_operator' ? (line?.facts.aiMinutes ?? 0) : 0,
        proposedMinutes: line?.facts.minutes ?? 0,
        stepMinutes: stepMinutesFor(line?.facts.minutes ?? 0, settings.timeSteps),
        maxSteps: settings.handymanMaxSteps,
        reason: breach.kind,
        // Every line that left his envelope, so the card names what the operator is to look at.
        lineKeys: [...new Set(envelope.breaches.map((item) => item.lineKey))],
        by,
      });
    }
  }
  if (!extra) await reviewSkuDraft(scope, base, 'edited', by, now);
  return {
    quoteId: base.quoteId,
    jobId: base.jobId,
    versionId,
    versionNo,
    status: asSystemDraft ? 'draft' : written,
    envelope,
    totalPence: totals.finalPricePence,
    depositPence,
  };
}

/**
 * The actor that approves extra work found on site: the system, never the handyman, who describes it
 * and sends it on.
 */
export const EXTRA_APPROVER = agentActor('extra-work');

/** The actor that approves Handy's own price for customer picks: the system, never a person. */
export const PICKS_APPROVER = agentActor('picks');

/**
 * Customer picks: approve Handy's current draft as the price the customer is sent, with nobody
 * approving it (the founder's decision, 21 Nov 2026). Whether the page offers it to book now (checked
 * first, at the same price, on an unsure scope) or shows only the guide range and named
 * offers is `instantPriceOf`'s, read when the page is opened. A held version (outside the envelope) is not approved here: Ben decides it.
 * A big or complex draft goes like any other (the founder, December 2026: all of them are priced by the
 * system until there is a plan for handing them over). One still held from before is passed here. A
 * price at a tenant's home that could not become the landlord's is held for the operator instead.
 * True when the draft is approved (or already was, by this path).
 */
export async function approveForPicks(
  scope: BusinessScope,
  versionId: string,
  now = new Date(),
  source?: ApprovalSource,
) {
  const version = await loadQuoteVersion(scope, versionId);
  if (!version) return false;
  // The job lock every contact path takes (`lockJobRow`, `lockContact`). FOR UPDATE would also refuse
  // the share lock an event naming the job takes on it, and Ben placing a job reaches here holding
  // the customer's row: a send settling on the job, waiting on that row, would close a deadlock.
  await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, version.jobId)))
    .for('no key update');
  const current = await loadQuoteVersion(scope, versionId);
  if (!current) return false;
  if (current.status === 'approved') return current.approvedBy === PICKS_APPROVER;
  if (current.status !== 'draft' || current.clarification != null) return false;
  // A quote a handyman made on site goes to the customer only when a person passes it: no automatic
  // approval, the unsent-quote watch's included, sends it. Ben's Send records who released it.
  if (!reviewOf(current.pricing)?.releasedBy && (await isSiteQuoteJob(scope, current.jobId))) return false;
  await assertQuoteScopeCurrent(scope, current);
  const { tenants, ended } = await clearForPicks(scope, current, now);
  if (!ended && awaitsRelease(current)) return false;
  // A tenant never pays, so a price at their home that is not the landlord's to pay waits for a person.
  if (tenants && !reviewOf(current.pricing)) {
    await holdForReview(scope, current, await quoteReviewReasons(scope, current), now);
    return false;
  }
  const priced = ended ?? current.pricing;
  const { settings } = await loadPricingSettings(scope);
  await scope.tx
    .update(quoteVersions)
    .set({
      status: 'approved',
      approvedBy: PICKS_APPROVER,
      approvedAt: now,
      envelopeCheck: 'inside',
      envelopeBreaches: [],
      pricing: {
        ...(priced as Record<string, unknown>),
        picksSend: true,
        handymanLabourSharePercent: settings.handymanLabourSharePercent,
      },
    })
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, versionId)));
  await appendEvent(scope, {
    type: 'quote.version_approved',
    actor: PICKS_APPROVER,
    subjectId: versionId,
    jobId: current.jobId,
    payload: {
      quoteId: current.quoteId,
      versionNo: current.versionNo,
      totalPence: current.totalPence,
      depositPence: current.depositPence,
      envelope: 'inside',
      ...(source ? { source } : {}),
    },
    idempotencyKey: `quote.version_approved:${versionId}`,
    occurredAt: now,
  });
  await flagReceiptsOnVersion(scope, versionId, current.jobId, PICKS_APPROVER);
  // Ben may have placed a lead before this first approval: his pay is agreed on it.
  await reviseAgreedPay(scope, {
    jobId: current.jobId,
    quoteVersionId: versionId,
    by: PICKS_APPROVER,
    at: now,
    firstOnly: true,
  });
  // Its lines stay proposed: no handyman stood behind them. Whoever is picked does the job as priced.
  return true;
}

/** Whether the version's price is held and stays so, since a tenant would be sent it. */
export async function heldForTenantsHome(scope: BusinessScope, versionId: string): Promise<boolean> {
  const version = await loadQuoteVersion(scope, versionId);
  return !!version && awaitsRelease(version) && tenantWouldPay(scope, version);
}

/**
 * A restarted draft waits for a person to read it and press Send (`releaseHeldPrice`), whatever its
 * size: the customer it is for has already been let down once, and nothing reaches them unseen.
 */
async function holdRestartedDraft(scope: BusinessScope, versionId: string, now: Date) {
  const version = await loadQuoteVersion(scope, versionId);
  if (!version || version.status !== 'draft') return;
  await holdForReview(scope, version, ['restarted'], now);
}

/**
 * A quote made on site that Ben has: its draft waits for a person whatever the watch or the price
 * writer would do, and `evidence` (gas or asbestos) stays on the version so no Send releases it. It raises
 * no card of its own unless `card` is set: a priced draft has no other card, so Ben's held-price card
 * is raised; an unpriced one has the site quote's own.
 */
export async function holdSiteQuoteDraft(
  scope: BusinessScope,
  versionId: string,
  evidence: 'gas' | 'asbestos' | null,
  now: Date,
  options: { card?: boolean } = {},
) {
  const version = await loadQuoteVersion(scope, versionId);
  if (!version || !['draft', 'revision'].includes(version.status)) return;
  await markReview(scope, version, {
    reasons: ['site_quote'],
    heldAt: now.toISOString(),
    ...(evidence ? { evidence } : {}),
  });
  await appendEvent(scope, {
    type: 'quote.version_held_for_review',
    actor: PICKS_APPROVER,
    subjectId: version.id,
    jobId: version.jobId,
    payload: {
      quoteId: version.quoteId,
      versionNo: version.versionNo,
      totalPence: version.totalPence,
      reasons: ['site_quote'],
    },
    idempotencyKey: `quote.version_held_for_review:${version.id}`,
    occurredAt: now,
  });
  if (options.card)
    await raiseException(scope, {
      kind: 'held',
      reason: 'quote_review',
      jobId: version.jobId,
      key: exceptionKey.quoteReview(version.jobId),
      context: { review: { quoteVersionId: version.id, reasons: ['site_quote'] } },
      by: PICKS_APPROVER,
      at: now,
    });
}

/**
 * What AI approval does for a standing draft before it judges it. A draft a tenant would be sent
 * becomes the landlord's where their home's landlord stands (`handRepairToLandlord`): one written
 * before that could happen. And it ends the check on a price held from when big or complex ones were:
 * no person is waited for, and its card closes. It carries no `releasedBy`, so the customer is never
 * told a person priced it. The version's pricing after that, or null where no check was ended.
 */
export async function endReviewHold(scope: BusinessScope, versionId: string, now = new Date()) {
  const version = await loadQuoteVersion(scope, versionId);
  if (version?.status !== 'draft') return null;
  return (await clearForPicks(scope, version, now)).ended;
}

async function isSiteQuoteJob(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [row] = await scope.tx
    .select({ id: siteQuotes.id })
    .from(siteQuotes)
    .where(and(eq(siteQuotes.businessId, scope.businessId), eq(siteQuotes.jobId, jobId)))
    .limit(1);
  return !!row;
}

/** `endReviewHold` of a standing draft, saying too whether a tenant would still be sent its price. */
async function clearForPicks(scope: BusinessScope, version: QuoteVersionView, now: Date) {
  // A restarted draft, and a quote from site Ben has, are held on purpose for a person to read: no automatic approval passes them.
  const held = reviewOf(version.pricing)?.reasons;
  if (held?.includes('restarted') || held?.includes('site_quote')) return { tenants: false, ended: null };
  const tenants =
    (await tenantWouldPay(scope, version)) &&
    !(await handRepairToLandlord(scope, { jobId: version.jobId, by: PICKS_APPROVER, at: now }));
  if (!awaitsRelease(version) || tenants) return { tenants, ended: null };
  const review = { ...reviewOf(version.pricing)!, releasedAt: now.toISOString() };
  await markReview(scope, version, review);
  await appendEvent(scope, {
    type: 'quote.version_review_released',
    actor: PICKS_APPROVER,
    subjectId: version.id,
    jobId: version.jobId,
    payload: { quoteId: version.quoteId, versionNo: version.versionNo },
    idempotencyKey: `quote.version_review_released:${version.id}`,
    occurredAt: now,
  });
  await clearReview(scope, version.jobId, RETIRED_CARDS_ACTOR, 'cleared');
  return { tenants, ended: { ...(version.pricing as Record<string, unknown>), review } };
}

async function markReview(scope: BusinessScope, version: QuoteVersionView, review: QuoteReview) {
  await scope.tx
    .update(quoteVersions)
    .set({ pricing: { ...(version.pricing as Record<string, unknown>), review } })
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, version.id)));
}

/** A price waits for the operator: a change of theirs to one already waiting is held again. */
export async function holdForReview(
  scope: BusinessScope,
  version: QuoteVersionView,
  reasons: QuoteReview['reasons'],
  now: Date,
) {
  await markReview(scope, version, { reasons, heldAt: now.toISOString() });
  await appendEvent(scope, {
    type: 'quote.version_held_for_review',
    actor: PICKS_APPROVER,
    subjectId: version.id,
    jobId: version.jobId,
    payload: {
      quoteId: version.quoteId,
      versionNo: version.versionNo,
      totalPence: version.totalPence,
      reasons,
    },
    idempotencyKey: `quote.version_held_for_review:${version.id}`,
    occurredAt: now,
  });
  // Only the held price's card decides it: a card for a quote left unsent would offer to close it.
  await resolveException(scope, {
    key: exceptionKey.quoteNotSent(version.id),
    resolution: 'cleared',
    by: PICKS_APPROVER,
    at: now,
  });
  await raiseException(scope, {
    kind: 'held',
    reason: 'quote_review',
    jobId: version.jobId,
    key: exceptionKey.quoteReview(version.jobId),
    context: { review: { quoteVersionId: version.id, reasons } },
    by: PICKS_APPROVER,
    at: now,
  });
}

/** A person passed this price: the version says who, and the record keeps it. */
async function recordRelease(
  scope: BusinessScope,
  version: QuoteVersionView,
  review: QuoteReview,
  by: Actor,
  now: Date,
) {
  await markReview(scope, version, { ...review, releasedAt: now.toISOString(), releasedBy: by });
  await appendEvent(scope, {
    type: 'quote.version_review_released',
    actor: by,
    subjectId: version.id,
    jobId: version.jobId,
    payload: { quoteId: version.quoteId, versionNo: version.versionNo },
    idempotencyKey: `quote.version_review_released:${version.id}`,
    occurredAt: now,
  });
}

/**
 * The operator's Send of a draft that never reached the customer is its check too: a big or complex
 * one that was never held is passed in their name, so `sendHandyPrice` sends it and does not hold it
 * for the same person. Any other draft is left as it is.
 */
export async function passUnheldPrice(
  scope: BusinessScope,
  versionId: string,
  byPartyId: string,
  now: Date,
): Promise<void> {
  const version = await loadForCheck(scope, versionId, byPartyId);
  if (version.status !== 'draft' || reviewOf(version.pricing)) return;
  const reasons = await quoteReviewReasons(scope, version);
  if (!reasons.length) return;
  const review = { reasons, heldAt: now.toISOString() };
  await recordRelease(scope, version, review, partyActor(byPartyId), now);
}

/** Close the job's review card: the price it asked about has gone, or no longer stands. */
const clearReview = (scope: BusinessScope, jobId: string, by: Actor, resolution: 'approved' | 'cleared') =>
  resolveException(scope, { key: exceptionKey.quoteReview(jobId), resolution, by });

/** A version whose check a person is passing; anyone without the operator's approval is refused. */
async function loadForCheck(scope: BusinessScope, versionId: string, byPartyId: string) {
  const version = await loadDecisionVersion(scope, versionId);
  const principal = isUuid(byPartyId) ? await loadPrincipal(scope, byPartyId) : null;
  if (!principal || !can(principal, 'approvals.decide'))
    throw new PermissionDeniedError(byPartyId, 'approvals.decide');
  return version;
}

/** The held draft the operator is deciding on; any other version is refused. */
async function loadHeldForReview(scope: BusinessScope, versionId: string, byPartyId: string) {
  const version = await loadForCheck(scope, versionId, byPartyId);
  if (!awaitsRelease(version)) throw new QuoteEditRejectedError(['This price is not waiting for a check.']);
  return version;
}

/**
 * The operator passes a price held for review as it stands: the system approves it as Handy's own
 * price and sends it, as any other. An approval in their own name would take the price off customer
 * picks' page. `after` runs in the same transaction.
 */
export async function releaseHeldPrice(
  db: Database,
  context: BusinessContext,
  input: { versionId: string; byPartyId: string },
  now: Date = new Date(),
  after?: (scope: BusinessScope, jobId: string) => Promise<void>,
): Promise<{ jobId: string; versionId: string }> {
  return withQuoteEconomics(db, context, async (scope) => {
    const version = await loadHeldForReview(scope, input.versionId, input.byPartyId);
    const evidence = reviewOf(version.pricing)?.evidence;
    if (evidence)
      throw new QuoteEditRejectedError([
        `This price names ${evidence === 'gas' ? 'gas work' : 'asbestos'}, which Handy does not price.`,
      ]);
    const by = partyActor(input.byPartyId);
    await recordRelease(scope, version, reviewOf(version.pricing)!, by, now);
    await clearReview(scope, version.jobId, by, 'approved');
    if (!(await sendHandyPrice(scope, version.id, now)))
      throw new QuoteEditRejectedError(['This price can no longer be sent: it needs a redraft.']);
    await after?.(scope, version.jobId);
    return { jobId: version.jobId, versionId: version.id };
  });
}

/**
 * The operator changes the lines of a price held for review. The result is a new draft of Handy's
 * own, held again: the operator sees its price before `releaseHeldPrice` sends it, even where the
 * change takes it under the money line. A change that moves nothing leaves the draft as it was.
 */
export async function reviseHeldPrice(
  db: Database,
  context: BusinessContext,
  input: { versionId: string; byPartyId: string; edit: unknown },
  now: Date = new Date(),
): Promise<{ jobId: string; versionId: string; totalPence: number }> {
  return withQuoteEconomics(db, context, async (scope) => {
    const held = await loadHeldForReview(scope, input.versionId, input.byPartyId);
    const written = await approveOrEditInScope(scope, input, now, false, true);
    if (written.versionId !== held.id) {
      const next = (await loadQuoteVersion(scope, written.versionId))!;
      const reasons = await quoteReviewReasons(scope, next);
      await holdForReview(scope, next, reasons.length ? reasons : reviewOf(held.pricing)!.reasons, now);
    }
    return { jobId: held.jobId, versionId: written.versionId, totalPence: written.totalPence };
  });
}

/**
 * The version a customer's change to the work would re-price by itself: the one approved by the system
 * (`PICKS_APPROVER`), or by the job's handyman while handymen still priced, standing on the job's
 * current scope before she has accepted it. A redraft may replace it (`draftAgentQuote`). Null for a
 * quote the operator approved, one approved by a handyman who no longer holds the job, a job already
 * booked, or a job with no approved price: a person reviews a change to those.
 */
export async function repriceableVersion(
  scope: BusinessScope,
  jobId: string,
): Promise<{ versionId: string; supersedesVersionId: string | null; handyPriced: boolean } | null> {
  if (!isUuid(jobId)) return null;
  const [row] = await scope.tx
    .select({
      versionId: quoteVersions.id,
      supersedesVersionId: quoteVersions.supersedesVersionId,
      approvedBy: quoteVersions.approvedBy,
      scopeVersion: quoteVersions.scopeVersion,
      jobScopeVersion: jobs.scopeVersion,
      stage: jobs.stage,
    })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .innerJoin(jobs, and(eq(jobs.businessId, quotes.businessId), eq(jobs.id, quotes.jobId)))
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quotes.jobId, jobId),
        eq(quoteVersions.status, 'approved'),
      ),
    );
  if (
    !row ||
    row.scopeVersion !== row.jobScopeVersion ||
    !STAGES_BEFORE_ACCEPTANCE.includes(row.stage) ||
    (row.approvedBy !== PICKS_APPROVER && !(await approvedByLead(scope, jobId, row.approvedBy)))
  )
    return null;
  // `handyPriced`: the system approved it, not a handyman from when handymen priced.
  return {
    versionId: row.versionId,
    supersedesVersionId: row.supersedesVersionId,
    handyPriced: row.approvedBy === PICKS_APPROVER,
  };
}

/** Whether the approval standing on a job is its live lead's own, from when handymen priced. */
async function approvedByLead(scope: BusinessScope, jobId: string, approvedBy: string | null) {
  if (!approvedBy) return false;
  const leadId = await liveLeadPartyId(scope, jobId);
  return !!leadId && approvedBy === partyActor(leadId);
}

/**
 * A revision drafted beside a handyman's approved quote while handymen still priced, not yet decided.
 * Nothing writes one now; the operator decides those left (`watchUnsentQuotes`).
 */
export async function waitingRevision(scope: BusinessScope, jobId: string): Promise<string | null> {
  if (!isUuid(jobId)) return null;
  const [row] = await scope.tx
    .select({ id: quoteVersions.id })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quotes.jobId, jobId),
        eq(quoteVersions.status, 'revision'),
      ),
    );
  return row?.id ?? null;
}

/**
 * The customer paid for the quote as her handyman approved it while a revision of it waited: the
 * revision is withdrawn, replaced by the version she paid for, so no later approval can replace a
 * price she has booked. Nothing when no revision waits.
 */
export async function withdrawRevision(
  scope: BusinessScope,
  input: { jobId: string; by: Actor; at: Date },
): Promise<void> {
  if (!isUuid(input.jobId)) return;
  const rows = await scope.tx
    .select({
      id: quoteVersions.id,
      quoteId: quoteVersions.quoteId,
      versionNo: quoteVersions.versionNo,
      status: quoteVersions.status,
    })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quotes.jobId, input.jobId),
        inArray(quoteVersions.status, ['approved', 'revision']),
      ),
    );
  const revision = rows.find((row) => row.status === 'revision');
  const paid = rows.find((row) => row.status === 'approved');
  if (!revision || !paid) return;
  await supersede(scope, revision, { versionId: paid.id, actor: input.by, jobId: input.jobId, at: input.at });
}

// ---------------------------------------------------------------- the operator's decision

export interface HeldDecisionInput {
  /** The held version. */
  versionId: string;
  byPartyId: string;
  decision: 'approve' | 'decline';
}

export interface HeldDecision {
  quoteId: string;
  jobId: string;
  versionId: string;
  versionNo: number;
  /** `offered` is held extra work the operator approved: it goes to the customer to accept. */
  status: 'approved' | 'offered' | 'declined';
}

/**
 * The operator closes a quote that never reached the customer, a draft, a revision or an approved
 * version whose link has not gone, without sending anything: it is declined, so nothing offers or
 * sends it later. False when it is no longer any of those. Refused while any try at its link is sent,
 * delivered or unsettled, because the customer may hold that price.
 */
export async function declineUnsentQuote(
  scope: BusinessScope,
  input: { versionId: string; byPartyId: string; at?: Date },
): Promise<boolean> {
  const version = isUuid(input.versionId) ? await loadQuoteVersion(scope, input.versionId) : null;
  if (!version) throw new QuoteVersionNotFoundError(input.versionId);
  const principal = isUuid(input.byPartyId) ? await loadPrincipal(scope, input.byPartyId) : null;
  if (!principal || !can(principal, 'approvals.decide'))
    throw new PermissionDeniedError(input.byPartyId, 'approvals.decide');
  // The job lock the gate takes before it records a send (`assertQuoteScopeCurrent`): no try at the
  // link can start between the read of its sends and the decline.
  await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, version.jobId)))
    .for('no key update');
  const mine = and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, version.id));
  const [current] = await scope.tx
    .select({ status: quoteVersions.status })
    .from(quoteVersions)
    .where(mine)
    .for('update');
  if (!current || !['draft', 'approved', 'revision'].includes(current.status)) return false;
  const tries = await sendStatusesByKey(scope, quoteLinkSendKeys(version.id));
  if ([...tries.values()].some((status) => status !== 'failed'))
    throw new StaleQuoteVersionError(version.id, current.status, 'unsent');
  const by = partyActor(input.byPartyId);
  const at = input.at ?? new Date();
  await scope.tx
    .update(quoteVersions)
    .set({ status: 'declined', declinedBy: by, declinedAt: at })
    .where(mine);
  await appendEvent(scope, {
    type: 'quote.version_declined',
    actor: by,
    subjectId: version.id,
    payload: { quoteId: version.quoteId, versionNo: version.versionNo },
    idempotencyKey: `quote.version_declined:${version.id}`,
    jobId: version.jobId,
    occurredAt: at,
  });
  return true;
}

/**
 * The operator decides a version that is outside the envelope. Approved, it becomes the quote's
 * version in the operator's name and replaces the one that stood; extra work is offered to the
 * customer instead, and replaces nothing until they accept it. Declined, it is closed and the
 * version that stood goes on standing. To adjust it instead, the operator edits the quote
 * (`approveOrEditQuote`), which replaces the held version.
 */
export async function decideHeldQuote(
  db: Database,
  context: BusinessContext,
  input: HeldDecisionInput,
): Promise<HeldDecision> {
  return withQuoteEconomics(db, context, async (scope) => {
    const held = isUuid(input.versionId) ? await loadQuoteVersion(scope, input.versionId) : null;
    if (!held) throw new QuoteVersionNotFoundError(input.versionId);
    const principal = isUuid(input.byPartyId) ? await loadPrincipal(scope, input.byPartyId) : null;
    if (!principal || !can(principal, 'approvals.decide'))
      throw new PermissionDeniedError(input.byPartyId, 'approvals.decide');
    await assertQuoteScopeCurrent(scope, held);
    if (held.status !== 'held')
      throw new StaleQuoteVersionError(held.id, held.status, 'waiting for a decision');
    const by = partyActor(input.byPartyId);
    const where = and(
      eq(quoteVersions.businessId, scope.businessId),
      eq(quoteVersions.id, held.id),
      eq(quoteVersions.status, 'held'),
    );
    // Held until this transaction ends, and only while it is still held: a withdrawal at completion,
    // or another decision, that got there first stands.
    const [still] = await scope.tx
      .select({ id: quoteVersions.id })
      .from(quoteVersions)
      .where(where)
      .for('update');
    if (!still) throw new StaleQuoteVersionError(held.id, held.status, 'waiting for a decision');
    const summary = { quoteId: held.quoteId, versionNo: held.versionNo };

    if (input.decision === 'decline') {
      await scope.tx
        .update(quoteVersions)
        .set({ status: 'declined', declinedBy: by, declinedAt: new Date() })
        .where(where);
      await appendEvent(scope, {
        type: 'quote.version_declined',
        actor: by,
        subjectId: held.id,
        payload: summary,
        idempotencyKey: `quote.version_declined:${held.id}`,
        jobId: held.jobId,
      });
      await resolveException(scope, {
        key: exceptionKey.outsideGuardrails(held.id),
        resolution: 'declined',
        by,
      });
      await resolveException(scope, {
        key: `quote_economics:${held.id}`,
        resolution: 'declined',
        by,
      });
      await closeExtraWorkOf(scope, held.id, 'declined', { actor: by, jobId: held.jobId });
      return { ...summary, jobId: held.jobId, versionId: held.id, status: 'declined' };
    }

    const lead = await liveLeadPartyId(scope, held.jobId);
    if (
      PricingRecord.parse(held.pricing).engine === 'rate_card' &&
      held.pricedFor !== (lead ? partyActor(lead) : null)
    ) {
      const decision = await approveOrEditInScope(
        scope,
        {
          versionId: held.id,
          byPartyId: input.byPartyId,
          ...((held.pricing as { extraWork?: unknown }).extraWork === true
            ? { kind: 'extra_work' as const }
            : {}),
        },
        new Date(),
        true,
      );
      return {
        quoteId: decision.quoteId,
        jobId: decision.jobId,
        versionId: decision.versionId,
        versionNo: decision.versionNo,
        status: decision.status as 'approved' | 'offered',
      };
    }
    const { settings } = await loadPricingSettings(scope);
    const finalShare = held.lines.some((line) => line.status === 'accepted' || line.status === 'declined')
      ? (held.pricing as { handymanLabourSharePercent: number }).handymanLabourSharePercent
      : settings.handymanLabourSharePercent;
    const economics = await checkStoredEconomics(scope, held, undefined, false, finalShare);
    if (economics.outcomes.every((basis) => basis.passed))
      await clearQuoteEconomics(scope, held.jobId, held.id, by);
    const pricing = {
      ...(held.pricing as Record<string, unknown>),
      economics,
      marginCheckPassed: economics.outcomes.every((basis) => basis.passed),
      handymanLabourSharePercent: finalShare,
    };
    if ((held.pricing as { extraWork?: unknown }).extraWork === true) {
      await offerHeldExtra(scope, held, { by, approvedBy: by, pricing });
      return { ...summary, jobId: held.jobId, versionId: held.id, status: 'offered' };
    }

    const { current } = await liveVersions(scope, held.quoteId);
    if (current) await supersede(scope, current, { versionId: held.id, actor: by, jobId: held.jobId });
    await scope.tx
      .update(quoteVersions)
      .set({ status: 'approved', approvedBy: by, approvedAt: new Date(), pricing })
      .where(where);
    await appendEvent(scope, {
      type: 'quote.version_approved',
      actor: by,
      subjectId: held.id,
      payload: {
        ...summary,
        totalPence: held.totalPence,
        depositPence: held.depositPence,
        envelope: 'outside',
      },
      idempotencyKey: `quote.version_approved:${held.id}`,
      jobId: held.jobId,
    });
    if (held.flexOptions && held.pricedFor)
      await enqueueJob(scope, {
        type: 'quote.flex_refresh',
        payload: { versionId: held.id },
        dedupeKey: `quote.flex_refresh:${held.id}:approved`,
      });
    await markLinesApproved(scope, held.id, by, held.jobId);
    await reviseAgreedPay(scope, {
      jobId: held.jobId,
      quoteVersionId: held.id,
      by,
      at: new Date(),
      firstOnly: true,
    });
    await resolveException(scope, {
      key: exceptionKey.outsideGuardrails(held.id),
      resolution: 'approved',
      by,
    });
    await flagReceiptsOnVersion(scope, held.id, held.jobId, by);
    return { ...summary, jobId: held.jobId, versionId: held.id, status: 'approved' };
  });
}

/** Held extra work is offered to the customer, who accepts or declines it. */
async function offerHeldExtra(
  scope: BusinessScope,
  held: QuoteVersionView,
  input: { by: Actor; approvedBy: Actor; pricing: Record<string, unknown> },
): Promise<void> {
  const { by } = input;
  const offeredRows = await scope.tx
    .update(quoteVersions)
    .set({ status: 'offered', approvedBy: input.approvedBy, approvedAt: new Date(), pricing: input.pricing })
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quoteVersions.id, held.id),
        eq(quoteVersions.status, 'held'),
      ),
    )
    .returning({ id: quoteVersions.id });
  if (offeredRows.length === 0)
    throw new StaleQuoteVersionError(held.id, held.status, 'waiting for a decision');
  await appendEvent(scope, {
    type: 'quote.version_offered',
    actor: by,
    subjectId: held.id,
    payload: {
      quoteId: held.quoteId,
      versionNo: held.versionNo,
      totalPence: held.totalPence,
      depositPence: held.depositPence,
    },
    idempotencyKey: `quote.version_offered:${held.id}`,
    jobId: held.jobId,
  });
  await markLinesApproved(scope, held.id, by, held.jobId);
  const offered = await scope.tx
    .update(extraWork)
    .set({ status: 'proposed' })
    .where(
      and(
        eq(extraWork.businessId, scope.businessId),
        eq(extraWork.quoteVersionId, held.id),
        inArray(extraWork.status, ['checking', 'held']),
      ),
    )
    .returning({ id: extraWork.id });
  for (const row of offered) {
    await appendEvent(scope, {
      type: 'extra.work_proposed',
      actor: by,
      subjectId: row.id,
      payload: { jobId: held.jobId, quoteVersionId: held.id, standing: 'proposed' },
      idempotencyKey: `extra.work_proposed:${row.id}:offered`,
      jobId: held.jobId,
    });
    // Whoever sent it first, there is nothing left for the operator to price.
    await resolveException(scope, { key: exceptionKey.foundWork(row.id), resolution: 'cleared', by });
  }
  await resolveException(scope, {
    key: exceptionKey.outsideGuardrails(held.id),
    resolution: 'approved',
    by,
  });
  await flagReceiptsOnVersion(scope, held.id, held.jobId, by);
}

// ---------------------------------------------------------------- extra work a handyman described

/** Extra work as lines nobody has priced: Handy's drafted ones, or the operator's. */
export interface FoundLines {
  lines: AgentDraftLine[];
  /**
   * Agreed lines that come off: work that will not be done, or that one of `lines` redoes. They are
   * credited at the price agreed for them.
   */
  removeLineKeys?: string[];
  /** The work must be seen before it can be priced or done safely. */
  surveyNeeded?: boolean;
  /** The operator who set these lines. Absent: they are Handy's. */
  byPartyId?: string;
}

export interface FoundWorkVersion {
  versionId: string;
  /** `held`: Handy's, waiting for the handyman's send or the operator. `offered`: the operator's. */
  status: 'held' | 'offered';
  /** Whether the price covers its costs. */
  coversCosts: boolean;
}

/**
 * Price what a handyman found on site, as new lines beside the version that stands, less any agreed
 * lines it takes off. That version goes on standing. Handy's price waits to be sent (`offerFoundWorkWithin`). The operator's goes straight to
 * the customer, and is refused when it does not cover its costs.
 */
export async function priceFoundWorkWithin(
  scope: BusinessScope,
  input: { versionId: string } & FoundLines,
  now: Date = new Date(),
): Promise<FoundWorkVersion> {
  const { versionId, ...found } = input;
  if (!found.lines.length && !found.removeLineKeys?.length)
    throw new QuoteEditRejectedError(['Extra work needs the line that was found.']);
  const decision = await approveOrEditInScope(
    scope,
    { versionId, byPartyId: found.byPartyId ?? '', kind: 'extra_work' },
    now,
    false,
    false,
    found,
  );
  const written = await loadQuoteVersion(scope, decision.versionId);
  return {
    versionId: decision.versionId,
    status: decision.status === 'held' ? 'held' : 'offered',
    coversCosts:
      (written?.pricing as { marginCheckPassed?: boolean } | undefined)?.marginCheckPassed !== false,
  };
}

/**
 * The job's handyman sends Handy's price of the work he described to the customer. He approves
 * nothing: the system does. `reassigned` when the price was made for somebody else's pay, and
 * `uncovered` when it no longer covers its costs: nothing is written for either.
 */
export async function offerFoundWorkWithin(
  scope: BusinessScope,
  input: { versionId: string; byPartyId: string },
): Promise<'offered' | 'reassigned' | 'uncovered'> {
  const held = await loadDecisionVersion(scope, input.versionId);
  await authorise(scope, input.byPartyId, held.jobId);
  await assertQuoteScopeCurrent(scope, held);
  if (held.status !== 'held') throw new StaleQuoteVersionError(held.id, held.status, 'waiting to be sent');
  const lead = await liveLeadPartyId(scope, held.jobId);
  if (
    PricingRecord.parse(held.pricing).engine === 'rate_card' &&
    held.pricedFor !== (lead ? partyActor(lead) : null)
  )
    return 'reassigned';
  const share = (held.pricing as { handymanLabourSharePercent: number }).handymanLabourSharePercent;
  const economics = await checkStoredEconomics(scope, held, undefined, false, share);
  if (!economics.outcomes.every((basis) => basis.passed)) return 'uncovered';
  await offerHeldExtra(scope, held, {
    by: partyActor(input.byPartyId),
    approvedBy: EXTRA_APPROVER,
    pricing: { ...(held.pricing as Record<string, unknown>), economics, marginCheckPassed: true },
  });
  return 'offered';
}

// ---------------------------------------------------------------- extra work the customer decides

export interface OfferedDecisionInput {
  /** The offered version. */
  versionId: string;
  /** The customer, or an operator deciding in their place. */
  byPartyId: string;
}

export interface OfferedDecision {
  quoteId: string;
  versionId: string;
  versionNo: number;
  status: 'approved' | 'declined';
  totalPence: number;
  depositPence: number;
}

/**
 * Who may accept or decline extra work: the job's customer, or an operator. A handyman proposes it;
 * he does not accept it for the customer. The customer is who the job names, not a role: they
 * answer on their quote page and hold no login.
 */
async function authoriseOffered(scope: BusinessScope, partyId: string, jobId: string): Promise<Actor> {
  const principal = isUuid(partyId) ? await loadPrincipal(scope, partyId) : null;
  if (!principal) throw new PermissionDeniedError(partyId, 'quotes.accept');
  if (can(principal, 'approvals.decide')) return partyActor(partyId);
  const [job] = await scope.tx
    .select({ customerPartyId: jobs.customerPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (job?.customerPartyId === partyId) return partyActor(partyId);
  throw new PermissionDeniedError(partyId, 'quotes.accept');
}

const offeredDecision = (version: QuoteVersionView, status: 'approved' | 'declined'): OfferedDecision => ({
  quoteId: version.quoteId,
  versionId: version.id,
  versionNo: version.versionNo,
  status,
  totalPence: version.totalPence,
  depositPence: version.depositPence,
});

/**
 * The customer accepts extra work that was inside the handyman's time steps. The offered version
 * becomes the quote that stands, and the one that stood is superseded. `approvedBy` stays the
 * handyman who stood behind the inputs: the customer accepts, they do not reprice it.
 *
 * Already accepted: the same answer, and nothing is written again. Called inside the caller's
 * transaction so a diary that cannot take the work rolls the acceptance back with it.
 */
export async function acceptOfferedWithin(
  scope: BusinessScope,
  input: OfferedDecisionInput,
): Promise<OfferedDecision> {
  const version = isUuid(input.versionId) ? await loadQuoteVersion(scope, input.versionId) : null;
  if (!version) throw new QuoteVersionNotFoundError(input.versionId);
  const by = await authoriseOffered(scope, input.byPartyId, version.jobId);
  if (version.status === 'approved') return offeredDecision(version, 'approved');
  await assertQuoteScopeCurrent(scope, version);
  if (version.status !== 'offered')
    throw new StaleQuoteVersionError(version.id, version.status, 'waiting for the customer');
  // Held until this transaction ends, and only while it is still offered: a decline or a withdrawal
  // that got there first stands.
  const [still] = await scope.tx
    .select({ id: quoteVersions.id })
    .from(quoteVersions)
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quoteVersions.id, version.id),
        eq(quoteVersions.status, 'offered'),
      ),
    )
    .for('update');
  if (!still) throw new StaleQuoteVersionError(version.id, version.status, 'waiting for the customer');

  const economics = await checkStoredEconomics(scope, version);
  // The figure a lead with no row yet held until this extra: read while that version still stands.
  const baselinePence = await standingPayPence(scope, version.jobId);
  const { current } = await liveVersions(scope, version.quoteId);
  if (current)
    await supersede(scope, current, {
      versionId: version.id,
      actor: by,
      jobId: version.jobId,
      acceptedByCustomer: true,
    });
  await scope.tx
    .update(quoteVersions)
    .set({
      status: 'approved',
      pricing: {
        ...(version.pricing as Record<string, unknown>),
        economics,
        marginCheckPassed: economics.outcomes.every((basis) => basis.passed),
      },
    })
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, version.id)));
  if (version.flexOptions && version.pricedFor)
    await enqueueJob(scope, {
      type: 'quote.flex_refresh',
      payload: { versionId: version.id },
      dedupeKey: `quote.flex_refresh:${version.id}:approved`,
    });
  await appendEvent(scope, {
    type: 'quote.version_approved',
    actor: by,
    subjectId: version.id,
    payload: {
      quoteId: version.quoteId,
      versionNo: version.versionNo,
      totalPence: version.totalPence,
      depositPence: version.depositPence,
      // Inside his time steps, or outside them and passed on by the operator. The row says which.
      envelope: version.envelopeCheck ?? 'inside',
    },
    idempotencyKey: `quote.version_accepted:${version.id}`,
    jobId: version.jobId,
  });
  if (version.lines.some((line) => line.status === 'accepted' || line.status === 'declined')) {
    for (const line of version.lines.filter((line) => line.status === 'approved_by_handyman')) {
      await scope.tx
        .update(quoteLines)
        .set({ status: 'accepted' })
        .where(and(eq(quoteLines.businessId, scope.businessId), eq(quoteLines.id, line.id)));
      await appendEvent(scope, {
        type: 'quote.line_status_set',
        actor: by,
        subjectId: line.id,
        payload: { quoteVersionId: version.id, from: line.status, to: 'accepted' },
        idempotencyKey: `quote.line_status_set:${line.id}:accepted`,
        jobId: version.jobId,
      });
    }
  }
  await reviseAgreedPay(scope, {
    jobId: version.jobId,
    quoteVersionId: version.id,
    causeId: version.id,
    by,
    at: new Date(),
    ...(baselinePence !== null ? { baselinePence } : {}),
  });
  return offeredDecision(version, 'approved');
}

/**
 * The customer declines extra work. The quote that stood is left standing, and the offer is closed.
 * Already declined: the same answer, and nothing is written again.
 */
export async function declineOfferedWithin(
  scope: BusinessScope,
  input: OfferedDecisionInput,
): Promise<OfferedDecision> {
  const version = isUuid(input.versionId) ? await loadQuoteVersion(scope, input.versionId) : null;
  if (!version) throw new QuoteVersionNotFoundError(input.versionId);
  const by = await authoriseOffered(scope, input.byPartyId, version.jobId);
  if (version.status === 'declined') return offeredDecision(version, 'declined');
  if (version.status !== 'offered')
    throw new StaleQuoteVersionError(version.id, version.status, 'waiting for the customer');

  const declined = await scope.tx
    .update(quoteVersions)
    .set({ status: 'declined', declinedBy: by, declinedAt: new Date() })
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quoteVersions.id, version.id),
        eq(quoteVersions.status, 'offered'),
      ),
    )
    .returning({ id: quoteVersions.id });
  if (declined.length === 0)
    throw new StaleQuoteVersionError(version.id, version.status, 'waiting for the customer');
  await appendEvent(scope, {
    type: 'quote.version_declined',
    actor: by,
    subjectId: version.id,
    payload: { quoteId: version.quoteId, versionNo: version.versionNo },
    idempotencyKey: `quote.version_declined:${version.id}`,
    jobId: version.jobId,
  });
  await resolveException(scope, {
    key: `quote_economics:${version.id}`,
    resolution: 'declined',
    by,
  });
  return offeredDecision(version, 'declined');
}

/**
 * Extra work nobody answered is withdrawn when the job is finished: the offer, or what was held for
 * the operator, is closed and the quote that stood goes on standing. Already closed: nothing is
 * written again.
 */
export async function withdrawOfferWithin(scope: BusinessScope, input: OfferedDecisionInput): Promise<void> {
  const version = isUuid(input.versionId) ? await loadQuoteVersion(scope, input.versionId) : null;
  if (!version) throw new QuoteVersionNotFoundError(input.versionId);
  await authorise(scope, input.byPartyId, version.jobId);
  if (version.status === 'declined' || version.status === 'superseded') return;
  if (version.status !== 'offered' && version.status !== 'held')
    throw new StaleQuoteVersionError(version.id, version.status, 'waiting for an answer');
  const by = partyActor(input.byPartyId);
  const withdrawn = await scope.tx
    .update(quoteVersions)
    .set({ status: 'declined', declinedBy: by, declinedAt: new Date() })
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quoteVersions.id, version.id),
        inArray(quoteVersions.status, ['offered', 'held']),
      ),
    )
    .returning({ id: quoteVersions.id });
  if (withdrawn.length === 0) return;
  await appendEvent(scope, {
    type: 'quote.version_declined',
    actor: by,
    subjectId: version.id,
    payload: { quoteId: version.quoteId, versionNo: version.versionNo },
    idempotencyKey: `quote.version_declined:${version.id}`,
    jobId: version.jobId,
  });
  await resolveException(scope, {
    key: `quote_economics:${version.id}`,
    resolution: 'cleared',
    by,
  });
  await closeExtraWorkOf(scope, version.id, 'withdrawn', { actor: by, jobId: version.jobId });
  // Held work that is withdrawn leaves Ben's queue with it.
  if (version.status === 'held')
    await resolveException(scope, {
      key: exceptionKey.outsideGuardrails(version.id),
      resolution: 'cleared',
      by,
    });
}

/** Accept extra work. Opens its own transaction; a diary change calls `acceptOfferedWithin` instead. */
export async function acceptOfferedQuote(
  db: Database,
  context: BusinessContext,
  input: OfferedDecisionInput,
): Promise<OfferedDecision> {
  return withQuoteEconomics(db, context, (scope) => acceptOfferedWithin(scope, input));
}

/** Decline extra work. The quote that stood is not replaced. */
export async function declineOfferedQuote(
  db: Database,
  context: BusinessContext,
  input: OfferedDecisionInput,
): Promise<OfferedDecision> {
  return withBusiness(db, context, (scope) => declineOfferedWithin(scope, input));
}

// ---------------------------------------------------------------- the customer's answer to each line

/** The lines cannot take these answers: they are answered already, name no line, or keep none. */
export class QuoteLinesFixedError extends Error {
  constructor(
    readonly versionId: string,
    reason: string,
  ) {
    super(`the lines of quote version ${versionId} cannot be answered so: ${reason}`);
    this.name = 'QuoteLinesFixedError';
  }
}

/**
 * The lines a customer keeps, priced as if they were the whole quote (the founder's call of 22 Nov
 * 2026): the job's rules, the time block above all, apply only while the jobs kept still qualify for
 * them. Crossing a job out of a quote over four hours on site that leaves it under four takes the 5%
 * off with it; 8 hours to between 4 and 8 takes 10% to 5%.
 *
 * Read from the version's own price record, never from anything about the customer: its price factor
 * basis is replayed on the kept lines alone, and each kept line moves by what the replay moves it, in
 * its adjustment (its materials are its own; its labour moves only by its share of the visit's
 * minimum, which depends on the lines kept). Every line of the version
 * comes back unchanged, in the quote's order, when:
 *   - no job is crossed (the quote prices exactly as it was stored)
 *   - the version has no price factor basis (an engine draft, an imported quote)
 *   - its stored lines are not what its basis prices (an edit, an own price, an emergency rate):
 *     the record does not explain the price, so it is not repriced from it
 *   - the commercial policy is active on it (its envelope is checked on the stored lines)
 * Service option lines are their own price on the work and pass through.
 *
 * Pure: the charge reads it for what it takes, and `decideQuoteLines` writes the same figures on
 * the lines kept, so the page, the checkout, the invoice and the job all read one price.
 */
export function keptLinesPriced(version: QuoteVersionView, accepted: readonly string[]): QuoteLineView[] {
  const kept = version.lines.filter((line) => accepted.includes(line.lineKey));
  const work = version.lines.filter((line) => !isServiceOptionLine(line));
  const keptWork = work.filter((line) => accepted.includes(line.lineKey));
  if (!keptWork.length || keptWork.length === work.length) return kept;
  const pricing = version.pricing as {
    factorBasis?: PriceFactorBasis;
    emergencyRate?: unknown;
  } | null;
  const basis = pricing?.factorBasis;
  if (!basis || pricing?.emergencyRate || ownPriceOf(version.pricing)) return kept;
  if (commercialIsActive(basis.config?.commercial, basis.inputs?.commercial)) return kept;
  let full: ReturnType<typeof replayPriceFactors>;
  let alone: ReturnType<typeof replayPriceFactors>;
  try {
    full = replayPriceFactors(basis);
    const keys = new Set(keptWork.map((line) => line.lineKey));
    alone = replayPriceFactors({
      ...basis,
      lines: basis.lines.filter((line) => keys.has(line.key)),
      ...(basis.lineOrder ? { lineOrder: basis.lineOrder.filter((key) => keys.has(key)) } : {}),
      ...(basis.adjustments ? { adjustments: basis.adjustments.filter((a) => keys.has(a.lineKey)) } : {}),
    });
  } catch {
    return kept;
  }
  // The basis must price every work line as it is stored, penny for penny, or it does not explain it.
  const fullOf = new Map(full.lines.map((line) => [line.key, line]));
  if (
    full.lines.length !== work.length ||
    work.some((line) => fullOf.get(line.lineKey)?.totalPence !== line.linePence)
  )
    return kept;
  const aloneOf = new Map(alone.lines.map((line) => [line.key, line]));
  return kept.map((line) => {
    if (isServiceOptionLine(line)) return line;
    const was = fullOf.get(line.lineKey)!;
    const now = aloneOf.get(line.lineKey);
    if (!now || now.materialsPence !== was.materialsPence) return line;
    const delta = now.totalPence - was.totalPence;
    if (delta === 0) return line;
    // The visit minimum (category_floor version 2) is shared over the lines kept, so a line's
    // labour moves with them; every other rule moves it in its adjustment.
    const labourDelta = now.labourPence - was.labourPence;
    const linePence = line.linePence + delta;
    return {
      ...line,
      labourPence: line.labourPence + labourDelta,
      adjustmentPence: line.adjustmentPence + delta - labourDelta,
      linePence,
      vatPence: vatWithin(linePence, line.vatRateBps),
    };
  });
}

/**
 * The version as it reads when the customer leaves out `declined`: wherever a left-out line is one
 * of an either-or pair whose other option is not left out, that option takes its place. Null when
 * both options of a pair are left out, because the customer keeps one of the two. The same version
 * comes back when nothing changes places, which is every quote without a pair.
 *
 * The job's rules are replayed on the options picked where the version's price record explains its
 * stored lines; otherwise each line keeps its own stored figures. Pure of writes: the page and the
 * checkout read it, and `decideQuoteLines` stores the same figures.
 */
export async function quoteAsPicked(
  scope: BusinessScope,
  version: QuoteVersionView,
  declined: readonly string[],
): Promise<QuoteVersionView | null> {
  const swaps = new Map<string, QuoteLineView>();
  for (const option of version.alternatives) {
    const counted = version.lines.find((line) => line.eitherOr === option.eitherOr);
    if (!counted || !declined.includes(counted.lineKey)) continue;
    if (declined.includes(option.lineKey)) return null;
    swaps.set(counted.lineKey, option);
  }
  if (!swaps.size) return version;

  const asStored = version.lines.map((line) => {
    const option = swaps.get(line.lineKey);
    return option ? { ...option, spare: false } : line;
  });
  const alternatives = version.alternatives.map((option) => {
    const replaced = version.lines.find(
      (line) => line.eitherOr === option.eitherOr && swaps.get(line.lineKey) === option,
    );
    return replaced ? { ...replaced, spare: true } : option;
  });
  const taken = [...swaps.values()].map((option) => option.lineKey);
  const repriced = repricedAsPicked(version, asStored, taken);
  const lines = repriced?.lines ?? asStored;
  const sum = (of: readonly QuoteLineView[], read: (line: QuoteLineView) => number) =>
    of.reduce((total, line) => total + read(line), 0);
  const moved = (read: (line: QuoteLineView) => number) => sum(lines, read) - sum(version.lines, read);
  const totalPence = version.totalPence + moved((line) => line.linePence);
  const labourPence = version.labourPence + moved((line) => line.labourPence);
  const materialsPence = version.materialsPence + moved((line) => line.materialsPence);

  const stored = version.pricing as Record<string, unknown>;
  let pricing = repriced ? pricingWithAdjustments(stored, repriced.basis) : stored;
  const terms = await quotePaymentTerms(scope, stored);
  const depositPercent = terms.depositLabourBps / 100;
  const options = flexOptionsOf(version.flexOptions);
  let flexOptions = version.flexOptions;
  if (options) {
    const tiers = flexConfigForPricing(await loadFlexConfig(scope), stored);
    const priced: FlexOptions = {
      baseTotalPence: totalPence,
      tiers: options.tiers.map((option) => {
        const [price] = flexTierPrices(
          { roundToWholePounds: tiers.config.roundToWholePounds, tiers: [option] },
          totalPence,
          totalPence - materialsPence,
          option.discountBasis === 'labour' ? 'labour' : 'total',
        );
        return {
          ...option,
          totalPence: price!.totalPence,
          discountPence: price!.discountPence,
          premiumPence: price!.premiumPence,
          depositPence: depositFor(price!.totalPence, materialsPence, depositPercent),
        };
      }),
    };
    flexOptions = priced;
    pricing = pricingWithDateTiers(pricing, priced, tiers, lines.length);
  }
  return {
    ...version,
    lines,
    alternatives,
    totalPence,
    labourPence,
    materialsPence,
    depositPence: depositFor(totalPence, materialsPence, depositPercent),
    flexOptions,
    pricing,
  };
}

/**
 * The picked lines with the job's rules replayed on them, or null where the version's price record
 * does not explain what it stored (as for `keptLinesPriced`): there is then nothing to replay.
 */
function repricedAsPicked(
  version: QuoteVersionView,
  picked: readonly QuoteLineView[],
  taken: readonly string[],
): { lines: QuoteLineView[]; basis: PriceFactorBasis } | null {
  const pricing = version.pricing as { emergencyRate?: unknown } | null;
  const basis = PricingRecord.safeParse(version.pricing).data?.factorBasis as PriceFactorBasis | undefined;
  if (!basis || pricing?.emergencyRate || ownPriceOf(version.pricing)) return null;
  if (commercialIsActive(basis.config?.commercial, basis.inputs?.commercial)) return null;
  const explains = (priced: FactoredPrice, lines: readonly QuoteLineView[]) =>
    lines.every((line) => priced.lines.find((p) => p.key === line.lineKey)?.totalPence === line.linePence);
  try {
    if (
      !explains(
        replayPriceFactors(basis),
        version.lines.filter((line) => !isServiceOptionLine(line)),
      )
    )
      return null;
    for (const option of version.alternatives.filter((line) => taken.includes(line.lineKey)))
      if (!explains(replayPriceFactors(withAlternatives(basis, [option.lineKey])), [option])) return null;
    const chosen = withAlternatives(basis, taken);
    const priced = replayPriceFactors(chosen);
    const lines: QuoteLineView[] = [];
    for (const line of picked) {
      if (isServiceOptionLine(line)) {
        lines.push(line);
        continue;
      }
      const now = priced.lines.find((p) => p.key === line.lineKey);
      if (!now || now.materialsPence !== line.materialsPence) return null;
      lines.push({
        ...line,
        labourPence: now.labourPence,
        adjustmentPence: now.totalPence - now.labourPence - line.materialsPence,
        linePence: now.totalPence,
        vatPence: vatWithin(now.totalPence, line.vatRateBps),
      });
    }
    return { lines, basis: chosen };
  } catch {
    return null;
  }
}

export interface QuoteLinesDecision {
  versionId: string;
  /** The keys of the lines the customer leaves out. Every other line is accepted. */
  declined: readonly string[];
  /** The customer, who answers; they do not reprice. */
  by: Actor;
}

/**
 * The customer's answer to each line of the version that stands (WP7, PRD requirement 20): the
 * `declined` lines declined, every other line accepted, so the lines kept are the job. A line is
 * answered once; the same answers again write nothing, and different ones are refused. Called
 * inside the caller's transaction, so the answers land with the hold they were given for.
 *
 * Proved by `decide-quote-lines.test.ts` and the journey
 * `customer-accepts-two-of-three-lines-and-pays-deposit` (packages/evals/v1).
 */
export async function decideQuoteLines(scope: BusinessScope, input: QuoteLinesDecision): Promise<void> {
  const stored = isUuid(input.versionId) ? await loadQuoteVersion(scope, input.versionId) : null;
  if (!stored) throw new QuoteVersionNotFoundError(input.versionId);
  if (stored.status !== 'approved') throw new StaleQuoteVersionError(stored.id, stored.status, 'approved');
  const keys = new Set([...stored.lines, ...stored.alternatives].map((line) => line.lineKey));
  if (input.declined.some((key) => !keys.has(key)))
    throw new QuoteLinesFixedError(stored.id, 'the quote has no such line');
  const version = await quoteAsPicked(scope, stored, input.declined);
  if (!version) throw new QuoteLinesFixedError(stored.id, 'one of the either-or options is kept');
  // The option of a pair the customer did not pick is left out, whether or not they named it.
  const declined = [...input.declined, ...version.alternatives.map((line) => line.lineKey)];
  // A service option is added to the work, never all there is: some of the work is kept.
  if (
    version.lines
      .filter((line) => !isServiceOptionLine(line))
      .every((line) => declined.includes(line.lineKey))
  )
    throw new QuoteLinesFixedError(version.id, 'no line would be kept');

  const accepted = version.lines.filter((line) => !declined.includes(line.lineKey));
  assertCommercialSelection(
    version,
    accepted.map((line) => line.lineKey),
  );
  const keptWork = accepted.filter((line) => !isServiceOptionLine(line));
  assertAcceptedCommercialEnvelope(
    version.pricing,
    keptWork.map((line) => line.lineKey),
    keptWork.reduce((sum, line) => sum + line.linePence, 0),
  );
  // Held until this transaction ends, so two answers given at once cannot both be written.
  const rows = await scope.tx
    .select({ id: quoteLines.id, lineKey: quoteLines.lineKey, status: quoteLines.status })
    .from(quoteLines)
    .where(and(eq(quoteLines.businessId, scope.businessId), eq(quoteLines.quoteVersionId, version.id)))
    .for('update');
  const wanted = (lineKey: string) => (declined.includes(lineKey) ? 'declined' : 'accepted');
  if (
    rows.some(
      (row) => (row.status === 'accepted' || row.status === 'declined') && row.status !== wanted(row.lineKey),
    )
  )
    throw new QuoteLinesFixedError(version.id, 'the lines are answered already');
  if (version !== stored) await keepPickedOptions(scope, stored, version, input.by);
  // The lines kept, priced as if they were the whole quote: the figures the checkout charged.
  const priced = new Map(
    keptLinesPriced(
      version,
      accepted.map((line) => line.lineKey),
    ).map((line) => [line.lineKey, line]),
  );
  const asStored = [...stored.lines, ...stored.alternatives];
  for (const row of rows) {
    if (row.status === 'accepted' || row.status === 'declined') continue;
    const to = wanted(row.lineKey);
    const was = asStored.find((line) => line.lineKey === row.lineKey)!;
    const repriced =
      to === 'accepted'
        ? priced.get(row.lineKey)
        : version.lines.find((line) => line.lineKey === row.lineKey);
    if (
      repriced &&
      (repriced.adjustmentPence !== was.adjustmentPence || repriced.labourPence !== was.labourPence)
    ) {
      await scope.tx
        .update(quoteLines)
        .set({ adjustmentPence: repriced.adjustmentPence, labourPence: repriced.labourPence })
        .where(and(eq(quoteLines.businessId, scope.businessId), eq(quoteLines.id, row.id)));
      await appendEvent(scope, {
        type: 'quote.line_kept_repriced',
        actor: input.by,
        subjectId: row.id,
        payload: {
          quoteVersionId: version.id,
          fromAdjustmentPence: was.adjustmentPence,
          toAdjustmentPence: repriced.adjustmentPence,
          fromLabourPence: was.labourPence,
          toLabourPence: repriced.labourPence,
          keptLines: priced.size,
        },
        idempotencyKey: `quote.line_kept_repriced:${row.id}`,
        jobId: version.jobId,
      });
    }
    await scope.tx
      .update(quoteLines)
      .set({ status: to })
      .where(and(eq(quoteLines.businessId, scope.businessId), eq(quoteLines.id, row.id)));
    await appendEvent(scope, {
      type: 'quote.line_status_set',
      actor: input.by,
      subjectId: row.id,
      payload: { quoteVersionId: version.id, from: row.status, to },
      idempotencyKey: `quote.line_status_set:${row.id}:${to}`,
      jobId: version.jobId,
    });
  }
}

/**
 * Make the either-or options the customer picked the ones the version counts, with the total,
 * deposit and date prices that go with them. Their line rows change with the answers
 * `decideQuoteLines` writes straight after, in the same transaction.
 */
async function keepPickedOptions(
  scope: BusinessScope,
  stored: QuoteVersionView,
  picked: QuoteVersionView,
  by: Actor,
) {
  // The replaced option leaves the count first: a pair never counts two, even inside a transaction.
  for (const spare of [true, false])
    for (const line of spare ? picked.alternatives : picked.lines) {
      const was = [...stored.lines, ...stored.alternatives].find((old) => old.id === line.id)!;
      if (was.spare === spare || line.spare !== spare) continue;
      await scope.tx
        .update(quoteLines)
        .set({ spare })
        .where(and(eq(quoteLines.businessId, scope.businessId), eq(quoteLines.id, line.id)));
    }
  await scope.tx
    .update(quoteVersions)
    .set({
      totalPence: picked.totalPence,
      labourPence: picked.labourPence,
      materialsPence: picked.materialsPence,
      depositPence: picked.depositPence,
      flexOptions: picked.flexOptions,
      pricing: picked.pricing,
    })
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, picked.id)));
  const keptLineIds = picked.lines.filter((line) => line.eitherOr).map((line) => line.id);
  await appendEvent(scope, {
    type: 'quote.version_option_kept',
    actor: by,
    subjectId: picked.id,
    payload: {
      keptLineIds,
      fromTotalPence: stored.totalPence,
      toTotalPence: picked.totalPence,
      depositPence: picked.depositPence,
    },
    idempotencyKey: `quote.version_option_kept:${picked.id}:${keptLineIds.join(',')}`,
    jobId: picked.jobId,
  });
}

// ---------------------------------------------------------------- the service options chosen

/**
 * Make priced options lines of a version and record them in its price factors: one `service_option`
 * entry for all of them, so a later addition widens the entry that is there rather than adding a
 * second. The work's own lines and price are untouched.
 */
async function insertServiceOptionLines(
  scope: BusinessScope,
  version: QuoteVersionView,
  priced: readonly PricedServiceOption[],
  vatRateBps: number,
  by: Actor,
  afterBooking = false,
): Promise<void> {
  let position =
    Math.max(-1, ...[...version.lines, ...version.alternatives].map((line) => line.position)) + 1;
  for (const option of priced) {
    const lineId = randomUUID();
    await scope.tx.insert(quoteLines).values({
      id: lineId,
      businessId: scope.businessId,
      quoteVersionId: version.id,
      position,
      lineKey: option.lineKey,
      // The customer's own choice: accepted as it is added, as the lines they kept are.
      status: 'accepted',
      description: option.label,
      category: SERVICE_OPTION_CATEGORY,
      priceBasis: 'service_option',
      minutes: option.minutes,
      // The option's own time is the baseline an edit of the job measures it from.
      aiMinutes: option.minutes,
      timeSource: 'catalogue',
      referencePence: option.pricePence,
      suggestedPence: option.pricePence,
      labourPence: option.pricePence,
      vatRateBps,
    });
    await appendEvent(scope, {
      type: 'quote.line_priced',
      actor: by,
      subjectId: lineId,
      payload: {
        quoteVersionId: version.id,
        position,
        category: SERVICE_OPTION_CATEGORY,
        minutes: option.minutes,
        labourPence: option.pricePence,
        materialsPence: 0,
        floorPence: null,
        ceilingPence: null,
        vatRateBps,
      },
      idempotencyKey: `quote.line_priced:${lineId}`,
      jobId: version.jobId,
    });
    position += 1;
  }

  // The price record: every entry keeps one effect per line, and the options' entry is the choice.
  const lineKeys = [...version.lines.map((line) => line.lineKey), ...priced.map((option) => option.lineKey)];
  const pricing = version.pricing as Record<string, unknown>;
  const factors = (Array.isArray(pricing.factors) ? pricing.factors : []) as Array<{
    name?: unknown;
    perLinePence?: unknown;
    inputs?: { options?: Array<Omit<ChosenServiceOption, 'pricePence'>> };
  }>;
  const widen = (factor: { perLinePence?: unknown }) =>
    Array.isArray(factor.perLinePence)
      ? {
          ...factor,
          perLinePence: [
            ...(factor.perLinePence as number[]),
            ...Array<number>(Math.max(0, lineKeys.length - factor.perLinePence.length)).fill(0),
          ],
        }
      : factor;
  const settingsVersion = await serviceOptionsSettingsVersion(scope, version.pricing);
  const entered = factors.find((factor) => factor.name === 'service_option');
  // Options added after the first are part of the same choice: its entry now lists them all.
  const chosenBefore: ChosenServiceOption[] = (entered?.inputs?.options ?? []).map((option) => ({
    ...option,
    pricePence: version.lines.find((line) => line.lineKey === option.lineKey)?.labourPence ?? 0,
  }));
  const entry = serviceOptionEntry([...chosenBefore, ...priced], lineKeys, settingsVersion);
  await scope.tx
    .update(quoteVersions)
    .set({
      pricing: {
        ...pricing,
        ...(afterBooking
          ? {
              optionsAddedAfterBooking: [
                ...optionsAddedAfterBooking(version),
                ...priced.map((option) => option.option),
              ],
            }
          : {}),
        factors: entered
          ? factors.map((factor) => (factor === entered ? entry : widen(factor)))
          : [...factors.map(widen), entry],
      },
    })
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, version.id)));
}

export interface ServiceOptionsChoice {
  versionId: string;
  /** The options the customer adds, each one of the version's offer. */
  options: readonly ServiceOption[];
  /** What the work lines kept come to at the customer's date tier, VAT included: the percentage's base. */
  workPence: number;
  /** The customer, who chooses; they do not price. */
  by: Actor;
}

/**
 * The service options the customer chose, made lines of the approved version they book (the
 * pricing-strategy calls of 22 Oct 2026): each at the business's price for it on this work, priced
 * here again and never handed in, accepted as it is added, on the `service_option` basis, and
 * recorded in the version's price factors beside the date tier as the customer's choice. The work's
 * own lines and its price are untouched, so the factor basis still prices the work as it stood.
 *
 * Called inside the caller's transaction once the lines are answered, so the options land with the
 * hold and the answers they were chosen with. The same options again write nothing; others, once
 * some are chosen, are refused (`QuoteLinesFixedError`), as the answers are. Refused with
 * `ServiceOptionUnavailableError` for one the version does not offer.
 */
export async function addServiceOptionLines(
  scope: BusinessScope,
  input: ServiceOptionsChoice,
): Promise<PricedServiceOption[]> {
  const version = isUuid(input.versionId) ? await loadQuoteVersion(scope, input.versionId) : null;
  if (!version) throw new QuoteVersionNotFoundError(input.versionId);
  if (version.status !== 'approved') throw new StaleQuoteVersionError(version.id, version.status, 'approved');
  // Held until this transaction ends, so two choices made at once cannot both be written.
  await scope.tx
    .select({ id: quoteLines.id })
    .from(quoteLines)
    .where(and(eq(quoteLines.businessId, scope.businessId), eq(quoteLines.quoteVersionId, version.id)))
    .for('update');
  const chosen = [...new Set(input.options)].sort();
  const already = version.lines.filter(isServiceOptionLine);
  if (already.length) {
    const had = already.map((line) => serviceOptionOfLine(line)).sort();
    if (had.length !== chosen.length || had.some((option, i) => option !== chosen[i]))
      throw new QuoteLinesFixedError(version.id, 'its service options are chosen already');
    return [];
  }
  if (!chosen.length) return [];
  const work = version.lines.filter((line) => !isServiceOptionLine(line));
  if (work.some((line) => line.status !== 'accepted' && line.status !== 'declined'))
    throw new QuoteLinesFixedError(version.id, 'the lines are not answered yet');
  const kept = work.filter((line) => line.status === 'accepted');
  const priced = priceServiceOptions(await serviceOptionsOffered(scope, version), chosen, input.workPence);
  await insertServiceOptionLines(scope, version, priced, serviceOptionVatRateBps(kept), input.by);
  await appendEvent(scope, {
    type: 'quote.service_options_chosen',
    actor: input.by,
    subjectId: version.id,
    payload: {
      quoteId: version.quoteId,
      versionNo: version.versionNo,
      options: priced.map((option) => option.option),
      optionsPence: priced.reduce((sum, option) => sum + option.pricePence, 0),
    },
    idempotencyKey: `quote.service_options_chosen:${version.id}`,
    jobId: version.jobId,
  });
  return priced;
}

/**
 * The service options a customer who has booked adds afterwards: made lines of the version they
 * booked, each at the price the business gave it before booking (`serviceOptionsLeft`), priced
 * here and never handed in. `workPence` is what the work was charged, as for the choice at
 * booking. The work's lines and what was charged for them are untouched; the caller raises the
 * invoice by what the options come to. Options already lines are refused as unavailable, so the
 * same ones asked twice add nothing the second time.
 */
export async function addServiceOptionLinesAfterBooking(
  scope: BusinessScope,
  /** `at` is when they added them, kept on the event: the job sheet dates the lines by it. */
  input: ServiceOptionsChoice & { at: Date },
): Promise<PricedServiceOption[]> {
  const version = isUuid(input.versionId) ? await loadQuoteVersion(scope, input.versionId) : null;
  if (!version) throw new QuoteVersionNotFoundError(input.versionId);
  if (version.status !== 'approved') throw new StaleQuoteVersionError(version.id, version.status, 'approved');
  // Before the lines are added: the figure a lead with no row yet held until now.
  const baselinePence = await standingPayPence(scope, version.jobId);
  await scope.tx
    .select({ id: quoteLines.id })
    .from(quoteLines)
    .where(and(eq(quoteLines.businessId, scope.businessId), eq(quoteLines.quoteVersionId, version.id)))
    .for('update');
  const chosen = [...new Set(input.options)].sort();
  if (!chosen.length) return [];
  const work = version.lines.filter((line) => !isServiceOptionLine(line));
  if (work.some((line) => line.status !== 'accepted' && line.status !== 'declined'))
    throw new QuoteLinesFixedError(version.id, 'the lines are not answered yet');
  const priced = priceServiceOptions(await serviceOptionsLeft(scope, version), chosen, input.workPence);
  await insertServiceOptionLines(
    scope,
    version,
    priced,
    serviceOptionVatRateBps(work.filter((line) => line.status === 'accepted')),
    input.by,
    true,
  );
  await appendEvent(scope, {
    type: 'quote.service_options_chosen',
    actor: input.by,
    subjectId: version.id,
    occurredAt: input.at,
    payload: {
      quoteId: version.quoteId,
      versionNo: version.versionNo,
      options: priced.map((option) => option.option),
      optionsPence: priced.reduce((sum, option) => sum + option.pricePence, 0),
    },
    idempotencyKey: `quote.service_options_chosen:${version.id}:${priced.map((option) => option.option).join(',')}`,
    jobId: version.jobId,
  });
  // A payable extra changes what the version works out to for the lead who already holds the job.
  if (priced.length)
    await reviseAgreedPay(scope, {
      jobId: version.jobId,
      quoteVersionId: version.id,
      by: input.by,
      at: input.at,
      causeId: optionPurchaseCause(
        version.id,
        priced.map((option) => option.option),
      ),
      ...(baselinePence !== null ? { baselinePence } : {}),
    });
  return priced;
}

// ---------------------------------------------------------------- Pick a Day's route band

/**
 * Record on the version what Pick a Day's route band, and an evening visit's fee, a checkout charges
 * (`eveningPence`, the version's own frozen fee or none; the route band is hos-day-packer-strategy; the
 * captain's Q1, "handyman keeps premium"): the band stored for `day` when the checkout charged it
 * (`chargedPence`), or none when the choice has no band or the charge applied none (an emergency-rate
 * version), so a later choice replaces an earlier one and his pay never holds a band the customer was
 * not charged. The band is the version's own, never the page's figure; refused as
 * `QuoteLinesFixedError` when the version has no band for that day, or the charge is not its band.
 * Returns what is recorded.
 */
export async function recordDateRouteChoice(
  scope: BusinessScope,
  input: {
    versionId: string;
    day: string | null;
    chargedPence: number;
    /** The evening fee the checkout charged on top; 0 for any other part of the day. */
    eveningPence?: number;
    checkoutKey: string;
    by: Actor;
  },
): Promise<DateRouteChosen | null> {
  const version = isUuid(input.versionId) ? await loadQuoteVersion(scope, input.versionId) : null;
  if (!version) throw new QuoteVersionNotFoundError(input.versionId);
  if (version.status !== 'approved') throw new StaleQuoteVersionError(version.id, version.status, 'approved');
  const option = flexOptionsOf(version.flexOptions)?.tiers.find((t) => t.tier === 'pick_a_day');
  let chosen: DateRouteChosen | null = null;
  if (input.day !== null) {
    const band = option ? routeBandFor(option, input.day) : null;
    if (band === 'unpriced')
      throw new QuoteLinesFixedError(version.id, `Pick a Day has no band for ${input.day}`);
    if (band && band.pence === input.chargedPence) {
      const kept = version.lines.filter((line) => line.status !== 'declined');
      const vatRateBps = Math.max(0, ...kept.map((line) => line.vatRateBps));
      chosen = {
        day: input.day,
        band: band.kind,
        bandPence: band.pence,
        vatPence: vatWithin(band.pence, vatRateBps),
        ...(band.lonePence ? { lonePence: band.lonePence } : {}),
      };
    }
  }
  if (input.chargedPence !== (chosen?.bandPence ?? 0))
    throw new QuoteLinesFixedError(
      version.id,
      `the checkout charged ${input.chargedPence}p, not Pick a Day's band for ${input.day ?? 'no day'}`,
    );
  // An evening's fee is the version's own, never the page's figure, and is paid on to the handyman.
  const eveningPence = input.eveningPence ?? 0;
  if (
    eveningPence !== 0 &&
    eveningPence !== eveningFeeOf(version.pricing) &&
    eveningPence !== eveningFeeOf(version.pricing, 'priority')
  )
    throw new QuoteLinesFixedError(
      version.id,
      `the checkout charged ${eveningPence}p, not the version's evening fee`,
    );
  const keptRates = version.lines.filter((line) => line.status !== 'declined').map((line) => line.vatRateBps);
  const evening = eveningPence
    ? { feePence: eveningPence, vatPence: vatWithin(eveningPence, Math.max(0, ...keptRates)) }
    : null;
  const pricing = version.pricing as Record<string, unknown>;
  const was = dateRouteChosenOf(pricing);
  if (
    JSON.stringify(was) !== JSON.stringify(chosen) ||
    JSON.stringify(eveningChosenOf(pricing)) !== JSON.stringify(evening)
  )
    await scope.tx
      .update(quoteVersions)
      .set({ pricing: { ...pricing, dateRouteChosen: chosen, eveningChosen: evening } })
      .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, version.id)));
  // Each checkout keeps its own choice, even when it repeats the version's: a payment that lands after a
  // later checkout changed the version's choice is still worth the band its own checkout charged.
  try {
    await appendEvent(scope, {
      type: 'quote.date_route_chosen',
      actor: input.by,
      subjectId: version.id,
      payload: {
        quoteId: version.quoteId,
        versionNo: version.versionNo,
        day: chosen?.day ?? null,
        band: chosen?.band ?? null,
        bandPence: chosen?.bandPence ?? 0,
        vatPence: chosen?.vatPence ?? 0,
        ...(chosen?.lonePence ? { lonePence: chosen.lonePence } : {}),
        ...(evening ? { eveningPence: evening.feePence } : {}),
      },
      idempotencyKey: `quote.date_route_chosen:${version.id}:${input.checkoutKey}`,
      jobId: version.jobId,
    });
  } catch (error) {
    // The same checkout recorded again is a retry: its choice is already on the record.
    if (!(error instanceof DuplicateEventError)) throw error;
  }
  return chosen;
}

/**
 * A paid booking moved to or from an evening: the version's record of what an evening charged follows
 * it, so his pay does. Answers the fee charged or given back, from the record as it stood.
 */
export async function recordEveningMove(
  scope: BusinessScope,
  input: { versionId: string; toEvening: boolean; changeId: string; by: Actor },
): Promise<{ chargePence: number; refundPence: number; vatRateBps: number }> {
  const version = isUuid(input.versionId) ? await loadQuoteVersion(scope, input.versionId) : null;
  if (!version) throw new QuoteVersionNotFoundError(input.versionId);
  if (version.status !== 'approved') throw new StaleQuoteVersionError(version.id, version.status, 'approved');
  const keptRates = version.lines.filter((line) => line.status !== 'declined').map((line) => line.vatRateBps);
  const vatRateBps = Math.max(0, ...keptRates);
  const moved = eveningMoveOf(version.pricing, { toEvening: input.toEvening });
  if (!moved.chargePence && !moved.refundPence) return { ...moved, vatRateBps };
  const evening = moved.chargePence
    ? { feePence: moved.chargePence, vatPence: vatWithin(moved.chargePence, vatRateBps) }
    : null;
  const pricing = version.pricing as Record<string, unknown>;
  await scope.tx
    .update(quoteVersions)
    .set({ pricing: { ...pricing, eveningChosen: evening } })
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, version.id)));
  const route = dateRouteChosenOf(pricing);
  await appendEvent(scope, {
    type: 'quote.date_route_chosen',
    actor: input.by,
    subjectId: version.id,
    payload: {
      quoteId: version.quoteId,
      versionNo: version.versionNo,
      day: route?.day ?? null,
      band: route?.band ?? null,
      bandPence: route?.bandPence ?? 0,
      ...(evening ? { eveningPence: evening.feePence } : {}),
    },
    idempotencyKey: `quote.date_route_chosen:${version.id}:evening:${input.changeId}`,
    jobId: version.jobId,
  });
  return { ...moved, vatRateBps };
}

// ---------------------------------------------------------------- reissuing a lapsed quote

/** The version's price is still held, or nobody has opened it: there is nothing to reissue. */
export class QuoteNotLapsedError extends Error {
  constructor(readonly versionId: string) {
    super(`quote version ${versionId} has not lapsed: its price still stands`);
    this.name = 'QuoteNotLapsedError';
  }
}

/** The quote has had its one reissue and its one renewal. What happens next is a person's call. */
export class ReissueSpentError extends Error {
  constructor(readonly versionId: string) {
    super(`quote version ${versionId} has already been reissued and renewed`);
    this.name = 'ReissueSpentError';
  }
}

/** The customer has accepted and paid: the price they paid stands. */
export class QuoteAlreadyAcceptedError extends Error {
  constructor(readonly jobId: string) {
    super(`job ${jobId} is already accepted: its quote is not reissued`);
    this.name = 'QuoteAlreadyAcceptedError';
  }
}

/** The stages at which a job's quote is still an offer. */
/**
 * The either-or options still open beside `lines`, each with the index of the line it would replace.
 * An option the customer has answered is left behind.
 */
function openOptionsBeside(version: QuoteVersionView, lines: readonly QuoteLineView[]) {
  return version.alternatives.flatMap((option) => {
    const at = lines.findIndex((line) => line.eitherOr === option.eitherOr);
    return at >= 0 && option.status !== 'declined' ? [{ option, at }] : [];
  });
}

/**
 * A line copied onto a new version. The materials are their own rows. The two totals are worked out
 * from the columns when the line is read, so they are not stored again. The new line takes the
 * database's moment, not the one it was copied from.
 */
function copiedLine(line: QuoteLineView) {
  const { materials, linePence, vatPence, createdAt, ...row } = line;
  if (linePence < 0 || vatPence < 0 || Number.isNaN(createdAt.getTime()))
    throw new RangeError('a copied line has no price');
  return { materials, row };
}

/**
 * Copy a version's lines, with their materials, onto a new version: each line moved by its share of
 * a change of price (`adjustmentPence`), every row with its event.
 */
async function copyLinesOnto(
  scope: BusinessScope,
  input: {
    versionId: string;
    lines: readonly QuoteLineView[];
    shares: readonly number[];
    by: Actor;
    jobId: string;
  },
): Promise<void> {
  for (const [index, line] of input.lines.entries()) {
    const { materials, row } = copiedLine(line);
    const lineId = randomUUID();
    await scope.tx.insert(quoteLines).values({
      ...row,
      id: lineId,
      quoteVersionId: input.versionId,
      adjustmentPence: row.adjustmentPence + (input.shares[index] ?? 0),
    });
    await appendEvent(scope, {
      type: 'quote.line_priced',
      actor: input.by,
      subjectId: lineId,
      payload: {
        quoteVersionId: input.versionId,
        position: row.position,
        category: row.category,
        minutes: row.minutes,
        labourPence: row.labourPence,
        materialsPence: row.materialsPence,
        floorPence: row.floorPence,
        ceilingPence: row.ceilingPence,
        vatRateBps: row.vatRateBps,
      },
      idempotencyKey: `quote.line_priced:${lineId}`,
      jobId: input.jobId,
    });
    for (const material of materials)
      await insertLineMaterial(scope, {
        lineId,
        material,
        actor: input.by,
        about: { jobId: input.jobId },
      });
  }
}

/**
 * One material onto a quote line, with its event: a price-list item by its SKU, a receipt by its
 * photo, or an allowance (an estimate for a part the price list does not hold) by its name. The one
 * place a material row is written.
 */
async function insertLineMaterial(
  scope: BusinessScope,
  input: { lineId: string; material: PricedMaterial; actor: Actor; about: { jobId?: string } },
): Promise<void> {
  const { lineId, material } = input;
  const id = randomUUID();
  const source = materialSourceOf(material);
  const customerSupplies = source !== 'receipt' && !!material.customerSupplies;
  if (source === 'allowance' && !material.name.trim()) throw new Error('an allowance has no name');
  if (source === 'allowance' && !customerSupplies && material.unitCostPence <= 0)
    throw new Error('an allowance has no estimated cost');
  await scope.tx.insert(quoteLineMaterials).values({
    id,
    businessId: scope.businessId,
    quoteLineId: lineId,
    source,
    skuId: source === 'price_list' ? material.skuId : null,
    name: source === 'price_list' ? null : material.name,
    receiptDocumentId: source === 'receipt' ? (material.receiptDocumentId as string) : null,
    needsCheck: source === 'receipt',
    customerSupplies,
    quantity: material.quantity,
    unitCostPence: material.unitCostPence,
  });
  const flag = customerSupplies ? { customerSupplies: true } : {};
  await appendEvent(scope, {
    type: 'quote.line_material_priced',
    actor: input.actor,
    subjectId: id,
    payload:
      source === 'receipt'
        ? {
            source,
            quoteLineId: lineId,
            documentId: material.receiptDocumentId as string,
            quantity: material.quantity,
            unitCostPence: material.unitCostPence,
          }
        : source === 'price_list'
          ? {
              source,
              quoteLineId: lineId,
              skuId: material.skuId as string,
              quantity: material.quantity,
              unitCostPence: material.unitCostPence,
              ...flag,
            }
          : {
              source,
              quoteLineId: lineId,
              quantity: material.quantity,
              unitCostPence: material.unitCostPence,
              ...flag,
            },
    idempotencyKey: `quote.line_material_priced:${id}`,
    ...input.about,
  });
}

export interface ReissueInput {
  /** The lapsed version. It must still be the one that stands. */
  versionId: string;
  /** Who asked for it: the customer refreshing the expired quote on its page, the desk's agent, or a person at the desk. */
  by: Actor;
  /** Our own delay caused the lapse (answer 141): the price is held at what it was. */
  ourDelay?: boolean;
}

export interface ReissuedQuote {
  quoteId: string;
  versionId: string;
  versionNo: number;
  kind: QuoteReissueKind;
  previousTotalPence: number;
  totalPence: number;
  depositPence: number;
}

/**
 * Issue a lapsed quote again, because someone asked (answer 153): nothing is reissued by itself.
 * The customer's page asks for the first reissue only; the renewal after it is the desk's. The first reissue is five per cent over the price that lapsed, rounded up to the pound,
 * or the same price when the lapse was our own delay; the one after it renews at that price
 * (answer 180); after that there is nothing to give. The new version is approved as the one it
 * replaces was, and its own price lock starts when the customer next opens it.
 *
 * The step is the rule's, not a person's: the command takes no price. The increase is spread over
 * the lines by what each came to, so the lines still add up to the total.
 */
export async function reissueQuote(
  db: Database,
  context: BusinessContext,
  input: ReissueInput,
  now: Date = new Date(),
): Promise<ReissuedQuote> {
  return withQuoteEconomics(db, context, async (scope) => {
    const base = isUuid(input.versionId) ? await loadQuoteVersion(scope, input.versionId) : null;
    if (!base) throw new QuoteVersionNotFoundError(input.versionId);
    await assertQuoteScopeCurrent(scope, base);
    if (base.status !== 'approved')
      throw new StaleQuoteVersionError(base.id, base.status, 'the approved version that stands');
    const [job] = await scope.tx
      .select({ stage: jobs.stage })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, base.jobId)));
    if (!job || !STAGES_BEFORE_ACCEPTANCE.includes(job.stage))
      throw new QuoteAlreadyAcceptedError(base.jobId);
    if ((await loadPriceLock(scope, base.id, now)).state !== 'lapsed') throw new QuoteNotLapsedError(base.id);
    const kind = nextReissue(base.reissueKind, input.ourDelay);
    if (!kind) throw new ReissueSpentError(base.id);
    // The work is issued again. Service options a customer chose before the price lapsed are left
    // behind with it, and the new version offers them afresh at the price on the day.
    const work = base.lines.filter((line) => !isServiceOptionLine(line));

    const { settings } = await loadPricingSettings(scope);
    const totalPence = reissuedTotalPence(base.totalPence, kind);
    const depositPence = depositFor(totalPence, base.materialsPence, settings.depositPercent);
    const shares = foldDeltaIntoLines(
      totalPence - base.totalPence,
      work.map((l) => l.linePence),
    );

    const moved = (line: QuoteLineView, share: number) => ({
      ...line,
      adjustmentPence: line.adjustmentPence + share,
      linePence: line.linePence + share,
    });
    const reissueLines = work.map((line, i) => moved(line, shares[i]!));
    // The rule's step on the price of each either-or pick as it lapsed, so keeping that option costs
    // what reissuing that price would have. The pick's other lines carry their own shares already,
    // so the option's share is what is left of the step.
    const options: Array<{ option: QuoteLineView; share: number }> = [];
    for (const { option, at } of openOptionsBeside(base, work)) {
      const lapsed = (await quoteAsPicked(scope, base, [work[at]!.lineKey]))!.totalPence;
      const others = totalPence - base.totalPence - shares[at]!;
      options.push({ option, share: reissuedTotalPence(lapsed, kind) - lapsed - others });
    }
    let pricing = base.pricing as Record<string, unknown>;
    const basis = PricingRecord.parse(pricing).factorBasis as PriceFactorBasis | undefined;
    const uplift = (lineKey: string, amountPence: number) => ({
      name: 'reissue_uplift' as const,
      version: 1,
      priorVersionId: base.id,
      lineKey,
      amountPence,
    });
    if (basis)
      pricing = pricingWithAdjustments(pricing, {
        ...basis,
        ...(basis.alternatives
          ? {
              alternatives: basis.alternatives.map((alternative) => {
                const found = options.find(({ option }) => option.lineKey === alternative.line.key);
                return found?.share
                  ? {
                      ...alternative,
                      adjustments: [
                        ...(alternative.adjustments ?? []),
                        uplift(alternative.line.key, found.share),
                      ],
                    }
                  : alternative;
              }),
            }
          : {}),
        lineOrder: work.map((line) => line.lineKey),
        adjustments: [
          ...(basis.adjustments ?? []),
          ...(totalPence !== base.totalPence
            ? work.map((line, index) => uplift(line.lineKey, shares[index]!))
            : []),
        ],
      });
    const reissued = {
      ...base,
      totalPence,
      lines: reissueLines,
      alternatives: options.map(({ option, share }) => moved(option, share)),
      // Each either-or pick is checked by replaying the new version's own record.
      ...(options.length ? { pricing, depositPence } : {}),
    };
    await checkStoredEconomics(scope, reissued, null, totalPence !== base.totalPence);
    const needsAutoCheck = base.approvedBy === agentActor('sku-auto-send');
    const versionId = randomUUID();
    const versionNo = await nextVersionNo(scope, base.quoteId);
    await supersede(scope, base, { versionId, actor: input.by, jobId: base.jobId, at: now });
    const { held } = await liveVersions(scope, base.quoteId);
    // An edit waiting for the operator was measured against the price that lapsed.
    if (held) await supersede(scope, held, { versionId, actor: input.by, jobId: base.jobId });

    const tiers = flexConfigForPricing(await loadFlexConfig(scope), base.pricing);
    const flexOptions = base.flexOptions
      ? flexOptionsFor(
          tiers.config,
          { finalPricePence: totalPence, totalMaterialsWithMarginPence: base.materialsPence },
          settings.depositPercent,
          await fittingFlexDays(
            scope,
            flexDaysOf(base.flexOptions) ?? {},
            base.pricedFor,
            await diaryMinutes(scope, longestPickMinutes(work, base.alternatives), [
              ...work,
              ...base.alternatives,
            ]),
            now,
          ),
          flexDiscountBasisOf(base.flexOptions),
        )
      : null;
    const reissueEconomics = await checkStoredEconomics(
      scope,
      reissued,
      flexOptions,
      totalPence !== base.totalPence,
    );
    pricing = pricingWithDateTiers(pricing, flexOptions, tiers, work.length);
    await scope.tx.insert(quoteVersions).values({
      id: versionId,
      businessId: scope.businessId,
      quoteId: base.quoteId,
      versionNo,
      status: needsAutoCheck ? 'draft' : 'approved',
      supersedesVersionId: base.id,
      scopeVersion: base.scopeVersion,
      createdBy: input.by,
      approvedBy: needsAutoCheck ? null : base.approvedBy,
      approvedAt: needsAutoCheck ? null : base.approvedAt,
      envelopeCheck: base.envelopeCheck,
      envelopeBreaches: base.envelopeBreaches,
      engineTotalPence: base.engineTotalPence,
      labourPence: base.labourPence,
      batchDiscountPercent: base.batchDiscountPercent,
      discountPence: base.discountPence,
      materialsPence: base.materialsPence,
      structuralPence: base.structuralPence,
      totalPence,
      depositPence,
      bandLowPence: null,
      bandHighPence: null,
      pricing: {
        ...pricing,
        ...(needsAutoCheck ? { autoSend: false } : {}),
        economics: reissueEconomics,
        marginCheckPassed: reissueEconomics.outcomes.every((basis) => basis.passed),
        reissue: { kind, fromVersionId: base.id, fromTotalPence: base.totalPence },
      },
      messaging: base.messaging,
      openQuestions: base.openQuestions,
      explanation: base.explanation,
      pricedFor: base.pricedFor,
      flexOptions,
      diff: diffQuoteVersions(
        { versionNo: base.versionNo, totalPence: base.totalPence, lines: work.map(diffableOf) },
        { versionNo, totalPence, lines: work.map(diffableOf) },
      ),
      reissueKind: kind,
    });
    if (base.flexOptions && base.pricedFor)
      await enqueueJob(scope, {
        type: 'quote.flex_refresh',
        payload: { versionId },
        dedupeKey: `quote.flex_refresh:${versionId}`,
      });
    await appendEvent(scope, {
      type: 'quote.version_reissued',
      actor: input.by,
      subjectId: versionId,
      payload: {
        quoteId: base.quoteId,
        versionNo,
        totalPence,
        depositPence,
        kind,
        reissuedFromVersionId: base.id,
      },
      idempotencyKey: `quote.version_reissued:${base.id}`,
      occurredAt: now,
      jobId: base.jobId,
    });

    await copyLinesOnto(scope, {
      versionId,
      lines: [...work, ...options.map(({ option }) => option)],
      shares: [...shares, ...options.map(({ share }) => share)],
      by: input.by,
      jobId: base.jobId,
    });
    if (base.flexOptions && base.pricedFor && (await pendingFlexRefresh(scope, base)))
      await enqueueJob(scope, {
        type: 'quote.refresh_flex',
        payload: { versionId },
        dedupeKey: `quote.refresh_flex:${versionId}`,
      });
    if (needsAutoCheck) await priceDraft(scope, base.jobId, versionId, now);
    return {
      quoteId: base.quoteId,
      versionId,
      versionNo,
      kind,
      previousTotalPence: base.totalPence,
      totalPence,
      depositPence,
    };
  });
}

export interface ImportedQuoteLine {
  description: string;
  category: JobCategory;
  minutes: number;
  labourPence: number;
  materialsPence: number;
}

export interface ImportedQuote {
  jobId: string;
  /** Stable across runs. The same key stores the price once. */
  sourceKey: string;
  standing: 'draft' | 'approved';
  /** The person who stands behind a price that was already sent. */
  approvedByPartyId?: string;
  agreedLabourSharePercent?: number;
  lines: ImportedQuoteLine[];
  depositPence: number;
  by: Actor;
}

/**
 * Store a price the current app already charged, as version 1 of the job's quote. The engine does
 * not recompute it. A draft can be repriced when someone approves it later; a price that was already
 * sent is stored approved, and a person stands behind it. Asked again, it changes nothing.
 */
export async function recordImportedQuote(
  scope: BusinessScope,
  input: ImportedQuote,
): Promise<{ quoteId: string; versionId: string; versionNo: number; created: boolean }> {
  if (!isUuid(input.jobId)) throw new JobNotFoundError(String(input.jobId));
  if (!input.sourceKey.trim()) throw new TypeError('an imported quote needs a stable source key');
  if (input.standing !== 'draft' && input.standing !== 'approved')
    throw new TypeError('an imported quote is a draft or already sent');
  if (input.lines.length < 1) throw new TypeError('an imported quote has at least one line');
  if (input.standing === 'approved' && !isUuid(input.approvedByPartyId ?? ''))
    throw new TypeError('a price that was already sent needs a person to stand behind it');

  if (
    input.standing === 'approved' &&
    (typeof input.agreedLabourSharePercent !== 'number' ||
      !Number.isInteger(input.agreedLabourSharePercent) ||
      input.agreedLabourSharePercent < 0 ||
      input.agreedLabourSharePercent > 100)
  )
    throw new TypeError('an approved imported quote needs its agreed labour share');

  const whole = (pence: number, label: string) => {
    if (!Number.isSafeInteger(pence) || pence < 0) throw new TypeError(`${label} is a whole number of pence`);
  };
  let labour = 0;
  let materials = 0;
  for (const line of input.lines) {
    if (!line.description.trim()) throw new TypeError('an imported line needs a description');
    if (!isJobCategory(line.category)) throw new TypeError('an imported line needs a known category');
    if (!Number.isInteger(line.minutes) || line.minutes < 0)
      throw new TypeError('an imported line takes a whole number of minutes');
    whole(line.labourPence, 'labour');
    whole(line.materialsPence, 'materials');
    labour += line.labourPence;
    materials += line.materialsPence;
  }
  const total = labour + materials;
  whole(total, 'the total');
  whole(input.depositPence, 'the deposit');
  if (input.depositPence > total) throw new TypeError('the deposit is more than the price');

  const idempotencyKey = `cutover:quote:${input.sourceKey}`;
  const [seen] = await scope.tx
    .select({ subjectId: events.subjectId })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.idempotencyKey, idempotencyKey)));
  if (seen) {
    const [version] = await scope.tx
      .select({ id: quoteVersions.id, quoteId: quoteVersions.quoteId, versionNo: quoteVersions.versionNo })
      .from(quoteVersions)
      .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, seen.subjectId)));
    return {
      quoteId: version?.quoteId ?? seen.subjectId,
      versionId: version?.id ?? seen.subjectId,
      versionNo: version?.versionNo ?? 1,
      created: false,
    };
  }

  const [existing] = await scope.tx
    .select({ id: quotes.id })
    .from(quotes)
    .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.jobId, input.jobId)));
  if (existing) {
    const [version] = await scope.tx
      .select({ id: quoteVersions.id, versionNo: quoteVersions.versionNo })
      .from(quoteVersions)
      .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.quoteId, existing.id)));
    return {
      quoteId: existing.id,
      versionId: version?.id ?? existing.id,
      versionNo: version?.versionNo ?? 1,
      created: false,
    };
  }

  const [job] = await scope.tx
    .select({ scopeVersion: jobs.scopeVersion })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
  if (!job) throw new JobNotFoundError(input.jobId);
  const vatRateBps = await vatRateFor(scope, (await loadPricingSettings(scope)).settings);
  const quoteId = randomUUID();
  const versionId = randomUUID();
  const approvedBy = input.standing === 'approved' ? partyActor(input.approvedByPartyId ?? '') : null;
  const written = input.lines.map((line, index) => {
    const lineKey = `imported-${index}`;
    const priced: PricedLine = {
      lineId: lineKey,
      description: line.description.trim(),
      category: line.category,
      pricingModel: 'time',
      priceBasis: 'reference',
      timeEstimateMinutes: line.minutes,
      referencePricePence: line.labourPence,
      suggestedPricePence: line.labourPence,
      guardedPricePence: line.labourPence,
      floorPence: null,
      ceilingPence: null,
      adjustmentFactors: [],
      materials: [],
      materialsCostPence: 0,
      materialsWithMarginPence: line.materialsPence,
      requiresMaterialCollection: false,
      fixedTier: null,
      sku: null,
      adjustmentPence: 0,
    };
    const facts: LineFacts = {
      lineKey,
      skuId: null,
      unitCount: null,
      selectedTier: null,
      minutes: line.minutes,
      aiMinutes: line.minutes,
      minutesLow: null,
      minutesHigh: null,
      allowanceMinutes: 0,
      timeSource: 'operator',
      confidence: null,
      checkThis: true,
      checkReason: 'imported from the current app; the price stood there',
      flags: [IMPORTED_FLAG],
      assumptions: [],
      notIncluded: [],
      unresolved: null,
      aiLabourPence: line.labourPence,
    };
    return { priced, facts };
  });
  const totals: PricedTotals = {
    lineItems: written.map((line) => line.priced),
    subtotalPence: labour,
    totalMaterialsWithMarginPence: materials,
    batchDiscount: { applied: false, discountPercent: 0, savingsPence: 0, reasoning: '' },
    finalPricePence: total,
    guardrails: {
      floorTriggered: false,
      ceilingTriggered: false,
      marginCheckPassed: false,
      returningCapTriggered: false,
      adjustments: [],
      originalPricePence: total,
      adjustedPricePence: total,
    },
  };

  await scope.tx.insert(quotes).values({ id: quoteId, businessId: scope.businessId, jobId: input.jobId });
  await appendEvent(scope, {
    type: 'quote.opened',
    actor: input.by,
    subjectId: quoteId,
    payload: { jobId: input.jobId },
    idempotencyKey: `quote.opened:${input.jobId}`,
    jobId: input.jobId,
  });
  await writeVersion(scope, {
    id: versionId,
    quoteId,
    jobId: input.jobId,
    versionNo: 1,
    status: input.standing,
    supersedesVersionId: null,
    scopeVersion: job.scopeVersion,
    createdBy: input.by,
    approvedBy,
    envelope: input.standing === 'approved' ? { check: 'inside', breaches: [] } : null,
    engineTotalPence: total,
    totals,
    depositPence: input.depositPence,
    band: null,
    pricing: { imported: true },
    handymanLabourSharePercent: input.standing === 'approved' ? input.agreedLabourSharePercent : undefined,
    messaging: null,
    vatRateBps,
    lines: written,
    idempotencyKey,
    unposted: true,
  });
  return { quoteId, versionId, versionNo: 1, created: true };
}

/** A moved-over line not yet filed: the lines the re-file reads, with the words the model files by. */
export interface LineToRefile {
  lineId: string;
  lineKey: string;
  description: string;
  category: JobCategory;
  subcategories: string[];
}

/**
 * The moved-over lines the re-file has not yet processed: lines of a version the cutover wrote
 * (`pricing.imported`, version 1), still filed `other`, with no sub-category and no re-file event. A line the
 * model left as `other` gets its event too, so a repeat run never reads it again.
 */
export async function importedLinesToRefile(scope: BusinessScope): Promise<LineToRefile[]> {
  return scope.tx
    .select({
      lineId: quoteLines.id,
      lineKey: quoteLines.lineKey,
      description: quoteLines.description,
      category: quoteLines.category,
      subcategories: quoteLines.subcategories,
    })
    .from(quoteLines)
    .innerJoin(
      quoteVersions,
      and(
        eq(quoteVersions.businessId, quoteLines.businessId),
        eq(quoteVersions.id, quoteLines.quoteVersionId),
      ),
    )
    .where(
      and(
        eq(quoteLines.businessId, scope.businessId),
        eq(quoteLines.category, 'other'),
        sql`${quoteLines.flags} @> array['imported']::text[]`,
        sql`cardinality(${quoteLines.subcategories}) = 0`,
        eq(quoteVersions.versionNo, 1),
        sql`${quoteVersions.pricing} @> '{"imported": true}'::jsonb`,
        sql`not exists (select 1 from ${events} e where e.business_id = ${quoteLines.businessId} and e.subject_id = ${quoteLines.id} and e.type = 'quote.line_refiled')`,
      ),
    )
    .orderBy(quoteLines.createdAt, quoteLines.id);
}

/**
 * Set a moved-over line's category and skills from its words. Only those two columns move: the
 * price, the time and the materials stay exactly as the old app charged them, so no pound changes.
 * It keeps one category (which prices) and every skill the words name, across trades. The line is
 * checked again under its lock, and each line is processed once: its one event is the record, so a
 * different answer on a repeat run cannot move it. A line that is not an unprocessed cutover line
 * is `skipped`; gas work is `gas` and left alone; one the model left as `other` is `unchanged`, with its event.
 */
export async function refileImportedLine(
  scope: BusinessScope,
  input: { lineId: string; category: JobCategory; subcategories: readonly string[]; by: Actor },
): Promise<'refiled' | 'unchanged' | 'skipped' | 'gas'> {
  const subcategories = subcategoriesAcross(input.subcategories);
  const [line] = await scope.tx
    .select({
      category: quoteLines.category,
      subcategories: quoteLines.subcategories,
      flags: quoteLines.flags,
      lineKey: quoteLines.lineKey,
      description: quoteLines.description,
      quoteVersionId: quoteLines.quoteVersionId,
      pricing: quoteVersions.pricing,
      versionNo: quoteVersions.versionNo,
      jobId: quotes.jobId,
    })
    .from(quoteLines)
    .innerJoin(
      quoteVersions,
      and(
        eq(quoteVersions.businessId, quoteLines.businessId),
        eq(quoteVersions.id, quoteLines.quoteVersionId),
      ),
    )
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(and(eq(quoteLines.businessId, scope.businessId), eq(quoteLines.id, input.lineId)))
    .for('update');
  if (!line) throw new TypeError(`this business has no quote line ${input.lineId}`);
  // An edit or a reissue copies the pricing record and the flag, so only version 1 is the cutover's own.
  const cutover = line.versionNo === 1 && (line.pricing as { imported?: unknown } | null)?.imported === true;
  if (
    !cutover ||
    line.category !== 'other' ||
    !line.flags.includes(IMPORTED_FLAG) ||
    line.subcategories.length > 0
  )
    return 'skipped';
  // Gas work is never moved, whatever a reviewed file or a model said of it.
  if (namesGasWork(line.description)) return 'gas';
  const [done] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, input.lineId),
        eq(events.type, 'quote.line_refiled'),
      ),
    )
    .limit(1);
  if (done) return 'skipped';
  const moves = input.category !== 'other' || subcategories.length > 0;
  if (moves)
    await scope.tx
      .update(quoteLines)
      .set({ category: input.category, subcategories })
      .where(and(eq(quoteLines.businessId, scope.businessId), eq(quoteLines.id, input.lineId)));
  await appendEvent(scope, {
    type: 'quote.line_refiled',
    actor: input.by,
    subjectId: input.lineId,
    payload: {
      quoteVersionId: line.quoteVersionId,
      lineKey: line.lineKey,
      fromCategory: line.category,
      category: input.category,
      subcategories,
    },
    idempotencyKey: `quote.line_refiled:${input.lineId}`,
    jobId: line.jobId,
  });
  return moves ? 'refiled' : 'unchanged';
}

/** Historical versions remain readable; new consequential decisions require the current scope. */
export async function assertQuoteScopeCurrent(
  scope: BusinessScope,
  version: { id: string; jobId: string; scopeVersion: number },
  options: { answering?: readonly string[] } = {},
): Promise<void> {
  const [job] = await scope.tx
    .select({ scopeVersion: jobs.scopeVersion })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, version.jobId)))
    .for('no key update');
  if (!job || job.scopeVersion !== version.scopeVersion) throw new StaleQuoteScopeError(version.id);
  if (await hasPendingQuoteInput(scope, version.jobId, version.id, options))
    throw new QuoteInputPendingError(version.id);
}

export class StaleQuoteScopeError extends Error {
  constructor(readonly versionId: string) {
    super(`quote version ${versionId} no longer describes the current scope: review the changed work`);
    this.name = 'StaleQuoteScopeError';
  }
}

/** Why something the customer sent stops a version going, in the terms Ben can act on; null where nothing does. */
export async function quoteInputHold(
  scope: BusinessScope,
  version: { id: string; jobId: string; scopeVersion: number },
): Promise<'change_held' | 'which_job' | 'message_waiting' | null> {
  try {
    await assertQuoteScopeCurrent(scope, version);
    return null;
  } catch (error) {
    if (!(error instanceof StaleQuoteScopeError)) throw error;
  }
  if (await quoteHeldForPerson(scope, version.jobId)) return 'change_held';
  return (await whichJobHolds(scope)).some((hold) => hold.jobId === version.jobId)
    ? 'which_job'
    : 'message_waiting';
}

/**
 * The work is still the work priced, but something the customer sent waits to be read or decided
 * (`hasPendingQuoteInput`). Unlike a change of scope it passes, so a send it stops is tried again.
 */
export class QuoteInputPendingError extends StaleQuoteScopeError {
  constructor(versionId: string) {
    super(versionId);
    this.name = 'QuoteInputPendingError';
  }
}

/** A sourced amendment invalidates the priced scope, while preserving its words and price history. */
export async function reviewQuoteScope(
  scope: BusinessScope,
  input: { jobId: string; turnId: string; by: Actor; pendingOnly?: boolean },
): Promise<Array<{ id: string; quoteId: string }>> {
  const mine = and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId));
  // The desk reviews a scope holding the customer's contact. FOR UPDATE would also refuse the share
  // lock an event naming the job takes on it: a send settling on the job would close a deadlock.
  const [job] = await scope.tx.select().from(jobs).where(mine).for('no key update');
  if (!job) return [];
  const versions = await scope.tx
    .select({
      id: quoteVersions.id,
      quoteId: quoteVersions.quoteId,
      status: quoteVersions.status,
      scopeVersion: quoteVersions.scopeVersion,
    })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quotes.jobId, job.id)));
  if (!['enquiry', 'scoping', 'quoted', 'accepted'].includes(job.stage)) return versions;
  if (
    input.pendingOnly &&
    (versions.some((version) => version.scopeVersion === job.scopeVersion && version.status === 'approved') ||
      !versions.some(
        (version) =>
          version.scopeVersion === job.scopeVersion && ['draft', 'offered', 'held'].includes(version.status),
      ))
  )
    return versions;
  const previous = job.scope as Record<string, unknown>;
  const sources = Array.isArray(previous.scopeReviewTurnIds) ? previous.scopeReviewTurnIds : [];
  if (sources.includes(input.turnId)) return versions;
  const scopeVersion = job.scopeVersion + 1;
  await scope.tx
    .update(jobs)
    .set({
      scopeVersion,
      scope: { ...previous, scopeReviewTurnIds: [...sources, input.turnId] },
    })
    .where(mine);
  const affected = versions.filter((version) => version.scopeVersion === job.scopeVersion);
  for (const version of affected)
    await closeCheckoutsOfVersion(scope, { quoteVersionId: version.id, by: input.by });
  await appendEvent(scope, {
    type: 'job.enquiry_projected',
    actor: input.by,
    subjectId: job.id,
    payload: { scopeVersion },
    jobId: job.id,
    idempotencyKey: `job.scope_review:${job.id}:${input.turnId}`,
  });
  return versions;
}

/** The checkout keeps the economic receipt through the one price writer. Preview uses spans only. */
export async function recordCheckoutEconomics(
  scope: BusinessScope,
  input: {
    versionId: string;
    jobId: string;
    checkoutId: string;
    basis: ContributionBasis;
    by: Actor;
  },
): Promise<void> {
  await scope.tx
    .select({ id: quoteVersions.id })
    .from(quoteVersions)
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, input.versionId)))
    .for('update');
  const version = await loadQuoteVersion(scope, input.versionId);
  if (!version || version.jobId !== input.jobId) throw new QuoteVersionNotFoundError(input.versionId);
  if (input.basis.passed) await clearQuoteEconomics(scope, version.jobId, version.id, input.by);
  const prior = version.pricing as Record<string, unknown>;
  if (JSON.stringify(prior.checkoutEconomics) === JSON.stringify(input.basis)) return;
  const revision = typeof prior.economicsRevision === 'number' ? prior.economicsRevision + 1 : 1;
  await scope.tx
    .update(quoteVersions)
    .set({
      pricing: {
        ...prior,
        economicsRevision: revision,
        checkoutEconomics: input.basis,
      },
    })
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, version.id)));
  const basis = input.basis;
  await appendEvent(scope, {
    type: 'quote.economics_checked',
    actor: input.by,
    subjectId: version.id,
    jobId: version.jobId,
    idempotencyKey: `quote.economics_checked:${input.checkoutId}:${revision}`,
    payload: {
      accountingAssumptionVersion: basis.accountingAssumptionVersion,
      paymentOption: basis.paymentOption,
      netSalesPence: basis.netSalesPence,
      variableCostsPence: basis.variableCostsPence,
      contributionPence: basis.contributionPence,
      passed: basis.passed,
    },
  });
}

// ---------------------------------------------------------------- erasure

/** Why a version's words are going, as @handy-os/compliance's redactions carry it. */
export interface QuoteWordsRedaction {
  reason: RedactionReason;
  /** The erasure request behind it, when there is one. */
  requestId?: string;
  actor: Actor;
  now: Date;
  /** What stands in for the words removed. */
  erasedWords: string;
}

/**
 * A quote version's prose goes, for an erasure (@handy-os/compliance `eraseParty`): the explanation
 * the quote page led with, the handyman's clarification, the open questions and the engine's
 * messaging, all written about the customer's own situation. No price is written: every amount, the
 * status, who approved it and every line as it was sold stay, which is the record the business
 * keeps for six years. It is here because a quote row is written only in this file.
 *
 * Answers whether anything went; a version with no words left writes nothing and records nothing.
 */
export async function redactQuoteVersionWords(
  scope: BusinessScope,
  versionId: string,
  how: QuoteWordsRedaction,
): Promise<boolean> {
  const mine = and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, versionId));
  const [version] = await scope.tx
    .select({
      explanation: quoteVersions.explanation,
      clarification: quoteVersions.clarification,
      openQuestions: quoteVersions.openQuestions,
      messaging: quoteVersions.messaging,
    })
    .from(quoteVersions)
    .where(mine)
    .for('update');
  if (!version) return false;
  const words = (text: string | null) => !!text && text !== how.erasedWords;
  const questions = Array.isArray(version.openQuestions) ? version.openQuestions.length : 1;
  if (!words(version.explanation) && !words(version.clarification) && !questions && version.messaging == null)
    return false;
  await scope.tx
    .update(quoteVersions)
    .set({
      explanation: version.explanation == null ? null : how.erasedWords,
      clarification: version.clarification == null ? null : how.erasedWords,
      openQuestions: [],
      messaging: null,
    })
    .where(mine);
  await appendEvent(scope, {
    type: 'quote.version_redacted',
    actor: how.actor,
    subjectId: versionId,
    payload: { reason: how.reason, ...(how.requestId ? { requestId: how.requestId } : {}) },
    idempotencyKey: `quote.version_redacted:${versionId}:${how.requestId ?? how.reason}`,
    occurredAt: how.now,
  });
  return true;
}

// ---------------------------------------------------------------- customer picks: a handyman's own price on record

export interface OwnPriceDecision {
  /** The handyman's proposed version. */
  versionId: string;
  by: Actor;
}

/**
 * A handyman's own price made before they were retired, whose offer has lapsed: it stops standing.
 * Nothing happens to a price that already stands no more (picked, superseded or withdrawn), so a
 * caller may withdraw every offer it closes without asking first.
 */
export async function withdrawOwnPrice(
  scope: BusinessScope,
  input: OwnPriceDecision,
  now: Date = new Date(),
): Promise<{ withdrawn: boolean }> {
  const proposed = isUuid(input.versionId) ? await loadQuoteVersion(scope, input.versionId) : null;
  if (!proposed) throw new QuoteVersionNotFoundError(input.versionId);
  const [job] = await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, proposed.jobId)))
    .for('update');
  if (!job) throw new JobNotFoundError(proposed.jobId);
  const [row] = await scope.tx
    .select({ status: quoteVersions.status })
    .from(quoteVersions)
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, proposed.id)));
  if (row?.status !== 'proposed') return { withdrawn: false };
  await scope.tx
    .update(quoteVersions)
    .set({ status: 'declined', declinedBy: input.by, declinedAt: now })
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, proposed.id)));
  await appendEvent(scope, {
    type: 'quote.version_declined',
    actor: input.by,
    subjectId: proposed.id,
    payload: { quoteId: proposed.quoteId, versionNo: proposed.versionNo },
    idempotencyKey: `quote.version_declined:${proposed.id}`,
    occurredAt: now,
    jobId: proposed.jobId,
  });
  return { withdrawn: true };
}
