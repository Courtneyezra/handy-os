/**
 * The lead agent as the worker runs it (docs/handover/WORK-PACKAGES.md WP3): its state config read
 * from the `state_config` table, synced once per business from the repository's file; its tools'
 * reads wired to the real services (the knowledge base's approved entries, the case's quote, the
 * diary through the one availability resolver, the gate, the autonomy ladder's level of an action in
 * the case's segment, read afresh on every turn; a product link a customer sent, through the safe fetcher); and its decisions written to the decision log, the gate's pass and
 * the quoter's reopen among them.
 */
import { createHash, randomUUID } from 'node:crypto';
import { gate } from '@handy-os/domain';
import { loadPaidCheckout } from '@handy-os/money';
import {
  gateBriefOf,
  leadCaseOf,
  loadStateConfigFile,
  oneLine,
  readProductLink,
  type LeadDecision,
  type LeadDeskDeps,
  type LeadReplay,
  type LeadGateRecord,
  type LeadPorts,
  type ProductLinkReader,
  type QuotePageFacts,
  type QuoteSummary,
} from '@handy-os/agents';
import {
  GATE_TAXONOMY,
  KNOWLEDGE_BASE_SEED,
  LANDLORD_LINK_PAGE_PARAM,
  QUOTE_GUARANTEE_MONTHS,
  landlordPagePath,
  outOfAreaWords,
  systemActor,
  type LeadState,
  type SkillId,
} from '@handy-os/contracts';
import {
  deskEmailFor,
  landlordFormUrl,
  refusedMobile,
  sendLandlordLink,
  type Providers,
} from '@handy-os/comms';
import {
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
  isTenantsRepair,
  notLandlordJoin,
} from '@handy-os/db';
import {
  approvedKnowledge,
  districtOf,
  firstNameOf,
  fullPostcodeIn,
  recordKnowledgeGap,
  isInServiceArea,
  readHouseRules,
  checkServiceArea,
  readServiceAreas,
  autonomyLevel,
  loadKnowledgeBaseSeed,
  isAgentTurn,
  caseSegment,
  loadCaseFile,
  SOCIABLE_HOURS,
  isWithinClock,
  open,
  openEnquiryJob,
  createCaseFile,
  recordAgentDecision,
  recordGateDecision,
  saveCaseFile,
  stateConfigFor,
  syncStateConfig,
  JobStageRefusedError,
  transitionJobStage,
  noteBookableDates,
  noteLetHomeWork,
  versionOffersEvenings,
  heldKindOf,
  projectEnquiry,
  returnedBefore,
} from '@handy-os/desk';
import {
  instantPageFlexible,
  instantPagePriority,
  instantPageStart,
  instantPageWhen,
  instantPageToday,
  jobNeeds,
  nobodyEligible,
  packerSettings,
  placesFor,
  quotePicksView,
  quoteWaitFor,
  recordHomeIssue,
  reopenSortedIssue,
  startQuoteWait,
  paidJobMoney,
} from '@handy-os/orchestration';
import {
  flexOptionsOf,
  quotePaymentTerms,
  quotePricedBy,
  longestPickMinutes,
  loadPriceLock,
  loadQuoteForJob,
  loadQuoteVersion,
  lastSentQuote,
  waitingRevision,
  quoteLink,
  quoteLinkStandingOf,
  repairsAwaitingLandlord,
  tenantDayWords,
  type QuoteVersionView,
  deliverQuoteNow,
  jobAwaitsReview,
  unsentApprovedVersion,
  type QuoteMessageComposer,
  requeueQuoteFollowUps,
  shownPrice,
  offerKeyOfJob,
  readLiveOffer,
  tagJobWithOffer,
} from '@handy-os/quoting';
import {
  diaryMinutes,
  openDays,
  quoteDiary,
  loadJobBooking,
  capacityOverDays,
  ukDay,
  addDays,
  weekdayOf,
  priorityWithheldOn,
} from '@handy-os/scheduling';
import {
  confirmPartyName,
  homeUnproven as homeUnprovenOf,
  issueLandlordLink,
  knownLandlordOf,
  payerNameLockOf,
  payerNameOfJob,
  setPayerName,
} from '@handy-os/identity';
import { and, eq, gt, gte, isNull, inArray, count, desc, or, sql, type AnyColumn } from 'drizzle-orm';
import {
  workingHoursDelayMs,
  type LeadNudgeDue,
  type LeadNudges,
  type LeadNudgeResult,
} from './dbos/lead-nudges';
import type { Desk } from '@handy-os/agents';
import { syncControl } from './desk-intake';
import { landlordChangePorts, type LandlordChatDeps } from './landlord-chat';
import { deskInputGuard } from './desk-currentness';

/**
 * The businesses whose `state_config` this process has synced from the repository's file, and into
 * whose knowledge base it has loaded the repository's seed (each key once, and a key the seed no longer
 * carries retired: Ben's own entries are never touched, and a draft never reaches the agent).
 */
const synced = new WeakMap<Database, Map<string, Promise<void>>>();

function syncOnce(db: Database, context: BusinessContext): Promise<void> {
  let byBusiness = synced.get(db);
  if (!byBusiness) synced.set(db, (byBusiness = new Map()));
  let done = byBusiness.get(context.businessId);
  if (!done) {
    done = withBusiness(db, context, async (scope) => {
      await syncStateConfig(scope, loadStateConfigFile(), systemActor('state-config'));
      await loadKnowledgeBaseSeed(scope, KNOWLEDGE_BASE_SEED);
    }).catch((error: unknown) => {
      byBusiness!.delete(context.businessId);
      throw error;
    });
    byBusiness.set(context.businessId, done);
  }
  return done;
}

/** Who a case is with: a landlord reads their own job's price, a tenant noted on it for the visit does not. */
async function partyOfCase(scope: BusinessScope, caseId: string): Promise<string | undefined> {
  const [owner] = await scope.tx
    .select({ partyId: schema.caseFiles.partyId })
    .from(schema.caseFiles)
    .where(and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.id, caseId)));
  return owner?.partyId;
}

/** The case's quote, read back as the agent may say it: lines, total and deposit; figures are read, never written. */
async function readQuote(
  db: Database,
  context: BusinessContext,
  quoteId: string,
  now: Date,
  /** The reader is the landlord who pays for this repair. */
  asItsLandlord = false,
  caseId = '',
): Promise<QuoteSummary | null> {
  return withBusiness(db, context, async (scope) => {
    const [quote] = await scope.tx
      .select({ jobId: schema.quotes.jobId })
      .from(schema.quotes)
      .where(and(eq(schema.quotes.businessId, scope.businessId), eq(schema.quotes.id, quoteId)));
    if (!quote) return null;
    // A tenant's repair is the landlord's to read: nothing of it, figure or link, reaches another chat.
    if (!asItsLandlord && (await isTenantsRepair(scope, quote.jobId, await partyOfCase(scope, caseId))))
      return null;
    const job = await loadQuoteForJob(scope, quote.jobId);
    const sent = job ? await lastSentQuote(scope, job.quoteId) : null;
    if (!sent) return null;
    // The approved version that stands, whether or not its own link has gone yet: a re-price on
    // this turn has replaced the one she was sent, and the figures read back are the new version's.
    // (While the quote is hidden for a person, or being re-priced, read_quote never asks: see
    // `linkIsUsable` in @handy-os/agents.)
    const [standing] = await scope.tx
      .select({ id: schema.quoteVersions.id })
      .from(schema.quoteVersions)
      .where(
        and(
          eq(schema.quoteVersions.businessId, scope.businessId),
          eq(schema.quoteVersions.quoteId, quoteId),
          eq(schema.quoteVersions.status, 'approved'),
        ),
      )
      .limit(1);
    const version =
      job?.current?.status === 'approved'
        ? job.current
        : ((standing ? await loadQuoteVersion(scope, standing.id) : null) ?? sent);
    // A lapsed price lock is the quote page's "This quote has expired": its refresh button gives a fresh
    // quote once (ruling 274), and after that the business reissues it.
    const lock = await loadPriceLock(scope, version.id, now);
    const [reissued] =
      lock.state === 'lapsed'
        ? await scope.tx
            .select({ kind: schema.quoteVersions.reissueKind })
            .from(schema.quoteVersions)
            .where(
              and(
                eq(schema.quoteVersions.businessId, scope.businessId),
                eq(schema.quoteVersions.id, version.id),
              ),
            )
        : [];
    const [link] = await scope.tx
      .select({ token: schema.quoteLinks.token })
      .from(schema.quoteLinks)
      .where(and(eq(schema.quoteLinks.businessId, scope.businessId), eq(schema.quoteLinks.quoteId, quoteId)));
    const [origin] = await scope.tx
      .select({ value: schema.settings.value })
      .from(schema.settings)
      .where(
        and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, 'app.public_origin')),
      );
    const [assigned] = await scope.tx
      .select({ contractorPartyId: schema.assignments.contractorPartyId })
      .from(schema.assignments)
      .where(
        and(
          eq(schema.assignments.businessId, scope.businessId),
          eq(schema.assignments.jobId, quote.jobId),
          // The lead's diary: a team day's partner holds a part of the job, never its days.
          eq(schema.assignments.role, 'lead'),
          isNull(schema.assignments.releasedAt),
        ),
      );
    // The total and deposit the page opens at, with the £50 step, so the desk never says a different price.
    const shown = await shownPrice(scope, version);
    // Once she has paid, the money is what her invoice holds (her tier, the pay-in-full saving, what
    // she added after booking, any fee, accepted extra work), read as her page reads it.
    const checkout = await loadPaidCheckout(scope, quote.jobId);
    const paid = checkout
      ? await paidJobMoney(scope, {
          jobId: quote.jobId,
          invoiceId: checkout.invoiceId!,
          standing: job?.current?.status === 'approved' ? job.current : null,
        })
      : null;
    const page = await quotePageFacts(scope, quote.jobId, version, now);
    const booking = await loadJobBooking(scope, quote.jobId);
    const own = booking?.status === 'held' && booking.holdExpiresAt > now ? booking.id : undefined;
    const diary = assigned
      ? await quoteDiary(
          scope,
          assigned.contractorPartyId,
          // A day the desk offers has to fit whichever either-or option she keeps.
          await diaryMinutes(
            scope,
            longestPickMinutes(
              version.lines.filter((line) => line.status !== 'declined'),
              version.alternatives,
            ),
            [...version.lines, ...version.alternatives],
          ),
          now,
          own,
          await versionOffersEvenings(scope, version),
        )
      : { dates: [] };
    // The quote sweep re-reads the diaries for this version and tells them once a day opens.
    if (
      assigned &&
      !diary.dates.length &&
      version.status === 'approved' &&
      !(await isTenantsRepair(scope, quote.jobId))
    )
      await noteBookableDates(scope, {
        jobId: quote.jobId,
        versionId: version.id,
        hasDates: false,
        by: systemActor('quote'),
        at: now,
      });
    return {
      // Customer picks: before anyone holds the job its days are the price page's (eligible handymen's
      // diaries), and Ben is alerted by picks' own clock when nobody claims it. Only
      // a job a handyman holds can have a diary with no day to offer.
      ...(assigned && !diary.dates.length ? { picker: 'no_days' as const } : {}),
      ref: quoteId,
      status: 'sent',
      lines: [
        ...version.lines.map((l) => ({
          id: l.lineKey,
          label: l.description,
          pence: l.linePence,
          // The customer's answer as the price writer recorded it (`decideQuoteLines`); a line the
          // handyman approved and the customer has not answered yet is unanswered.
          status: l.status === 'accepted' || l.status === 'declined' ? l.status : ('unanswered' as const),
        })),
        // An either-or option still open, named as one so the desk can give its price without ever
        // reading it as part of the total.
        ...version.alternatives.flatMap((option) => {
          const counted = version.lines.find((l) => l.eitherOr === option.eitherOr);
          return counted && option.status !== 'declined'
            ? [
                {
                  id: option.lineKey,
                  label: `Either-or option in place of "${counted.description}", not in the total: ${option.description}`,
                  pence: option.linePence,
                  status: 'unanswered' as const,
                },
              ]
            : [];
        }),
      ],
      totalPence: shown.totalPence,
      depositPence: shown.depositPence,
      ...(paid
        ? {
            paid: { totalPence: paid.totalPence, paidPence: paid.paidPence, balancePence: paid.balancePence },
          }
        : {}),
      link: link && typeof origin?.value === 'string' ? quoteLink(link.token, origin.value) : null,
      ...(reissued ? { expired: { canRefresh: reissued.kind === null } } : {}),
      ...(lock.state === 'live' && lock.lockedUntil ? { heldUntil: lock.lockedUntil.toISOString() } : {}),
      page,
      pricedBy: quotePricedBy(version),
    };
  });
}

/**
 * What the customer's own quote page shows, read from what decides it (the founder, 26 Nov 2026):
 * Handy's fixed price, from its first day or with no day to book online
 * (`instantPageStart`, the page's own days), with Priority, today and Let us pick while it offers
 * them (`instantPagePriority`, `instantPageToday`, `instantPageFlexible`); Handy's guide, with nothing
 * to book; or the quote
 * page with its own dates and the date tiers this version offers. Then the pay-in-full saving its
 * payment terms give, and the page's guarantee. Customer picks' page (`quotePicksView`) stands until a
 * person approved the price or a handyman holds the job, when the page is the ordinary quote page.
 */
async function quotePageFacts(
  scope: BusinessScope,
  jobId: string,
  version: QuoteVersionView,
  now: Date,
): Promise<QuotePageFacts> {
  const picks = await quotePicksView(scope, jobId, now);
  const terms = await quotePaymentTerms(scope, version.pricing);
  const payInFullPercent =
    terms.payInFullDiscountBps > 0 ? Math.round(terms.payInFullDiscountBps / 100) : null;
  if (picks && !picks.held) {
    const start = picks.mode === 'instant' ? await instantPageStart(scope, jobId, version, now) : null;
    const priority = picks.mode === 'instant' && (await instantPagePriority(scope, jobId, version, now));
    const flexible =
      picks.mode === 'instant' && Boolean(await instantPageFlexible(scope, jobId, version, null, now));
    const today = picks.mode === 'instant' ? await instantPageToday(scope, jobId, version, now) : null;
    return {
      kind: picks.mode === 'instant' ? 'instant' : 'guide',
      firstDay: start?.day ?? null,
      dateOptions: [...(priority ? (['priority'] as const) : []), ...(flexible ? (['relax'] as const) : [])],
      payInFullPercent,
      guaranteeMonths: QUOTE_GUARANTEE_MONTHS,
      // Today's offer is daytime: an evening is booked from a day, never as today's Priority.
      ...(today ? { today: today.slots.filter((slot) => slot !== 'evening') } : {}),
    };
  }
  // The tiers the page offers (apps/api's `tiersOnPage`): Priority only with a day in its reach.
  const withheld = await priorityWithheldOn(
    scope,
    version.lines.filter((line) => line.status !== 'declined'),
  );
  const tiers = (flexOptionsOf(version.flexOptions)?.tiers ?? []).filter(
    (tier) => !tier.premium || (!withheld && tier.days.length > 0),
  );
  return {
    kind: 'full',
    firstDay: null,
    dateOptions: tiers.map((tier) => tier.tier),
    payInFullPercent,
    guaranteeMonths: QUOTE_GUARANTEE_MONTHS,
  };
}

/**
 * The business's handymen, and the one who holds this job (ruling 276): the live lead assignment,
 * however he came to hold it, never an offer. Every contractor's name is read, and anyone ever offered
 * this job, so the reply guard knows every name it must not give before he accepts. A party whose
 * personal data was erased has no name to give.
 */
async function handymenOf(
  scope: BusinessScope,
  jobId: string | null,
): Promise<{ names: string[]; accepted: string | null }> {
  const { parties, roleAssignments, offers, assignments } = schema;
  const named = (partyId: AnyColumn) =>
    and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId), isNull(parties.erasedAt));
  const contractors = await scope.tx
    .select({ name: parties.displayName })
    .from(roleAssignments)
    .innerJoin(parties, named(roleAssignments.partyId))
    .where(and(eq(roleAssignments.businessId, scope.businessId), eq(roleAssignments.role, 'contractor')));
  if (!jobId) return { names: [...new Set(contractors.map((c) => c.name))], accepted: null };
  const offered = await scope.tx
    .select({ name: parties.displayName })
    .from(offers)
    .innerJoin(parties, named(offers.contractorPartyId))
    .where(and(eq(offers.businessId, scope.businessId), eq(offers.jobId, jobId)));
  const [lead] = await scope.tx
    .select({ name: parties.displayName })
    .from(assignments)
    .innerJoin(parties, named(assignments.contractorPartyId))
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  return {
    names: [...new Set([...contractors, ...offered].map((c) => c.name))],
    accepted: lead?.name ?? null,
  };
}

/** Days the assigned handyman's diary has room on, through the one resolver. None while nobody is assigned. */
async function proposeSlots(
  db: Database,
  context: BusinessContext,
  jobId: string | null,
  within: 'this_week' | 'next_week' | 'two_weeks',
  now: Date,
) {
  if (!jobId) return [];
  return withBusiness(db, context, async (scope) => {
    const [assigned] = await scope.tx
      .select({ contractorPartyId: schema.assignments.contractorPartyId })
      .from(schema.assignments)
      .where(
        and(
          eq(schema.assignments.businessId, scope.businessId),
          eq(schema.assignments.jobId, jobId),
          // The lead's diary: a team day's partner holds a part of the job, never its days.
          eq(schema.assignments.role, 'lead'),
          isNull(schema.assignments.releasedAt),
        ),
      );
    const today = ukDay(now);
    const remaining = 7 - ((weekdayOf(today) + 6) % 7);
    const from = within === 'next_week' ? addDays(today, remaining) : today;
    const count = within === 'this_week' ? remaining : within === 'next_week' ? 7 : remaining + 7;
    // The one placer's answer while allocation.strategy is on: the days its fit accepts for the job's
    // real length, with or without a handyman assigned. Off, nothing is offered unassigned, as built.
    const packer = await packerSettings(scope);
    const minutesNeeded = packer ? (await jobNeeds(scope, jobId)).minutes : 0;
    const placed =
      packer && minutesNeeded > 0
        ? await placesFor(scope, jobId, {
            now,
            packer,
            ...(assigned
              ? {
                  handymen: [
                    { partyId: assigned.contractorPartyId, firstName: '', rating: null, miles: null },
                  ],
                }
              : {}),
            window: { from, through: addDays(from, count - 1), minutes: minutesNeeded, accept: true },
          })
        : null;
    if (!assigned) return (placed?.dates ?? []).map((d) => ({ date: d.day, reason: null }));
    const placedDays = new Set(placed?.dates.map((d) => d.day));
    const days = await capacityOverDays(
      scope,
      { contractorPartyId: assigned.contractorPartyId, from, days: count },
      now,
    );
    // The evening is offered as the quote page offers it: on a quote that promises it, for work that
    // fits the free evening.
    const current = (await loadQuoteForJob(scope, jobId))?.current;
    const evenings = current ? await versionOffersEvenings(scope, current) : false;
    const minutes = current
      ? await diaryMinutes(
          scope,
          longestPickMinutes(
            current.lines.filter((line) => line.status !== 'declined'),
            current.alternatives,
          ),
          [...current.lines, ...current.alternatives],
        )
      : 0;
    return days.flatMap((d) => {
      const daytime =
        d.offered && d.freeMinutes.am + d.freeMinutes.pm > 0 && (!placed || placedDays.has(d.day));
      const evening =
        evenings && openDays([d], minutes, { evenings: true }).some((o) => o.slots.includes('evening'));
      return daytime || evening
        ? [
            {
              date: d.day,
              reason: null,
              ...(evening ? { evening: true as const } : {}),
              ...(daytime ? {} : { daytime: false as const }),
            },
          ]
        : [];
    });
  });
}

/**
 * The customer turns the reply being written answers: the case's own (`LeadCase.answering`) and, as a
 * reply covers every earlier message of theirs by position, those the conversation never carried (a
 * stop since lifted). None of them counts against the quote's link.
 */
async function answeredTurns(
  scope: BusinessScope,
  conversationId: string,
  answering: readonly string[] | undefined,
): Promise<string[]> {
  if (!answering) return [];
  const earlier = await scope.tx
    .select({ id: schema.turns.id })
    .from(schema.turns)
    .where(
      and(
        eq(schema.turns.businessId, scope.businessId),
        eq(schema.turns.conversationId, conversationId),
        eq(schema.turns.direction, 'inbound'),
      ),
    );
  return [...answering, ...earlier.map((turn) => turn.id)];
}

export function leadAgentFor(
  db: Database,
  context: BusinessContext,
  now: () => Date = () => new Date(),
  nudges?: LeadNudges,
  assertCurrent?: (scope: BusinessScope) => Promise<void>,
  readLink: ProductLinkReader = (url) => readProductLink(url),
  /**
   * How the turn sends the quote as its own reply when it goes on that turn (`LeadPorts.deliverQuote`):
   * the gate's providers, the customer's web origin and the quote message's composer. Absent, the
   * quote goes by its queued send and the turn's reply goes as written.
   */
  quoteDelivery?: { providers: Providers; publicSiteOrigin?: string; compose?: QuoteMessageComposer },
  /** The gate a landlord's private link leaves by. Absent, none is sent. */
  links?: { providers: Providers; publicSiteOrigin?: string },
  /** How a landlord's papers are fetched and read. */
  papers: LandlordChatDeps = {},
  /** A replay run's composer switches; production wires none. */
  replay?: LeadReplay,
): LeadDeskDeps {
  // A held tree job drafts nothing, so its home and payer are placed here, once for the case as it
  // stands: the payer reads of one reply share that projection, which also makes the landlord handover.
  // The turn that proves the home saves it only after the reply, so it is placed before the one notice.
  const placed = new WeakMap<object, { key: string; done: Promise<void> }>();
  const placeTreeHome = (
    file: Parameters<typeof projectEnquiry>[1]['file'],
    jobId: string,
  ): Promise<void> => {
    if (!file.held.some((item) => heldKindOf(item) === 'tree_work_priced_by_hand')) return Promise.resolve();
    const key = `${jobId}:${file.facts.length}:${file.turns.length}:${file.held.length}`;
    const seen = placed.get(file);
    if (seen?.key === key) return seen.done;
    const done = withBusiness(db, context, async (scope) => {
      await assertCurrent?.(scope);
      await projectEnquiry(scope, { jobId, file, by: systemActor('lead') });
    });
    placed.set(file, { key, done });
    done.catch(() => placed.delete(file));
    return done;
  };
  return {
    ...(replay ? { replay } : {}),
    ...(links
      ? {
          async sendHomesLink(_file, { partyId, tab, propertyId }) {
            const url = await withBusiness(db, context, async (scope) => {
              await assertCurrent?.(scope);
              const landlord = await knownLandlordOf(scope, partyId);
              if (!landlord) return null;
              const link = await issueLandlordLink(scope, {
                landlordId: landlord.landlordId,
                by: systemActor('lead'),
                now: now(),
              });
              const page = await landlordFormUrl(scope, link.token, links.publicSiteOrigin);
              const to = new URLSearchParams({
                [LANDLORD_LINK_PAGE_PARAM]: landlordPagePath(tab, propertyId),
              });
              return page && `${page}?${to}`;
            });
            if (!url) throw new Error('no address to build their link from');
            const sent = await sendLandlordLink(
              db,
              context,
              { partyId, url },
              { providers: links.providers, now, whatsappInWindow: true },
            );
            if (sent.outcome !== 'sent')
              throw new Error(sent.outcome === 'refused' ? sent.reason : sent.outcome);
          },
        }
      : {}),
    ...(nudges
      ? {
          nudges: {
            async sent(file, from) {
              await nudges.start({
                businessId: context.businessId,
                caseFileId: file.id,
                fromTurnId: from.turnId,
                sentAt: from.sentAt,
                nudges: from.nudges,
                ...(from.afterNudge ? { afterNudge: from.afterNudge } : {}),
              });
            },
            async replied(file) {
              const last = file.turns.filter(isAgentTurn).at(-1);
              if (last)
                await nudges.cancel(context.businessId, file.id, last.nudgeFromTurnId ?? last.id, 'reply');
            },
          },
        }
      : {}),
    quoteAnswered: (file, answer) =>
      withBusiness(db, context, async (scope) => {
        // A reply to a customer who waited out a staff hold restarts the follow-ups from the handback,
        // whether or not the model counted it as answering a request.
        const returned = await returnedBefore(scope, file, answer.turnId, answer.sources);
        if (!answer.answers && !returned) return;
        await requeueQuoteFollowUps(
          scope,
          { jobId: answer.jobId, anchorTurnId: answer.turnId },
          now(),
          returned ?? undefined,
        );
      }),
    // The reply with the wait line went: the customer's one update and Ben's alert go on the clock.
    quoteWaitSent: (_file, wait) =>
      withBusiness(db, context, (scope) =>
        startQuoteWait(
          scope,
          {
            jobId: wait.jobId,
            versionId: wait.versionId,
            turnId: wait.turnId,
            sentAt: new Date(wait.sentAt),
          },
          now(),
        ),
      ),
    async config(state: LeadState) {
      await syncOnce(db, context);
      return withBusiness(db, context, (scope) => stateConfigFor(scope, state));
    },
    refusedMobile: (partyId) => withBusiness(db, context, (scope) => refusedMobile(scope, partyId)),
    nameCustomer: (_file, partyId, name, turnId) =>
      withBusiness(db, context, (scope) =>
        confirmPartyName(scope, {
          partyId,
          name,
          by: systemActor('lead'),
          // The key is kept in the event record, which cannot be erased, so it never holds the name.
          // A random part makes a change back to an earlier name a new event, not a replay.
          idempotencyKey: `party.name_confirmed:lead:${turnId}:${randomUUID()}`,
        }),
      ),
    tagOffer: (_file, jobId) =>
      withBusiness(db, context, async (scope) => {
        const at = now();
        const live = await readLiveOffer(scope, at);
        if (!live) return;
        await tagJobWithOffer(scope, {
          jobId,
          offerKey: live.key,
          source: 'lead',
          by: systemActor('lead'),
          at,
          whileLive: true,
        });
      }),
    async earlierLocation(file) {
      return withBusiness(db, context, async (scope) => {
        const [owner] = await scope.tx
          .select({ partyId: schema.caseFiles.partyId })
          .from(schema.caseFiles)
          .where(and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.id, file.id)));
        if (!owner) return null;
        const earlier = await scope.tx
          .select({ id: schema.caseFiles.id, record: schema.caseFiles.record })
          .from(schema.caseFiles)
          .where(
            and(
              eq(schema.caseFiles.businessId, scope.businessId),
              eq(schema.caseFiles.partyId, owner.partyId),
              sql`${schema.caseFiles.id} <> ${file.id}`,
              isNull(schema.caseFiles.redactedAt),
            ),
          )
          .orderBy(desc(schema.caseFiles.openedAt), desc(schema.caseFiles.id))
          .limit(20);
        // Their latest job's full postcode, as an earlier conversation's own record holds it (answer 220).
        for (const row of earlier) {
          const where = (row.record as { job?: { location?: unknown } }).job?.location;
          const postcode = fullPostcodeIn(typeof where === 'string' ? where : null);
          if (postcode) return { postcode, caseId: row.id };
        }
        return null;
      });
    },
    async enrich(file, leadCase) {
      return withBusiness(db, context, async (scope) => {
        const [owner] = await scope.tx
          .select({ partyId: schema.caseFiles.partyId, conversationId: schema.caseFiles.conversationId })
          .from(schema.caseFiles)
          .where(and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.id, file.id)));
        if (!owner) throw new Error('the lead case has no customer');
        const deskEmail = await deskEmailFor(scope, {
          conversationId: owner.conversationId,
          by: systemActor('lead'),
        });
        if (deskEmail) leadCase = { ...leadCase, deskEmail };
        const live = await readLiveOffer(scope, now());
        if (live)
          leadCase = {
            ...leadCase,
            offer: {
              name: live.name,
              contact: !!leadCase.jobId && (await offerKeyOfJob(scope, leadCase.jobId)) === live.key,
            },
          };
        // A call is offered once in a conversation, not once a case: another case on the same
        // conversation that offered one counts (the captain's bench, 22 Oct 2026).
        if (!leadCase.callOffered) {
          const [offered] = await scope.tx
            .select({ id: schema.caseFiles.id })
            .from(schema.caseFiles)
            .where(
              and(
                eq(schema.caseFiles.businessId, scope.businessId),
                eq(schema.caseFiles.conversationId, owner.conversationId),
                sql`${schema.caseFiles.id} <> ${file.id}`,
                sql`(jsonb_typeof(${schema.caseFiles.record}->'callOffer') = 'object'
                  or ${schema.caseFiles.record}->'parties' @> '[{"callOffered": true}]'::jsonb)`,
              ),
            )
            .limit(1);
          if (offered) leadCase = { ...leadCase, callOffered: true };
        }
        const [replies] = await scope.tx
          .select({ total: count() })
          .from(schema.turns)
          .innerJoin(
            schema.conversations,
            and(
              eq(schema.conversations.businessId, schema.turns.businessId),
              eq(schema.conversations.id, schema.turns.conversationId),
            ),
          )
          .where(
            and(
              eq(schema.turns.businessId, scope.businessId),
              eq(schema.conversations.partyId, owner.partyId),
              eq(schema.turns.direction, 'outbound'),
              or(
                eq(schema.turns.approver, 'agent:desk'),
                sql`exists (
                  select 1 from ${schema.events}
                  where ${schema.events.businessId} = ${schema.turns.businessId}
                    and ${schema.events.subjectId} = ${schema.turns.id}
                    and ${schema.events.type} = 'turn.recorded'
                    and starts_with(${schema.events.idempotencyKey}, 'turn.recorded:send:approved_send:')
                )`,
              ),
              inArray(schema.turns.status, ['sent', 'delivered', 'pending', 'unknown']),
              gte(schema.turns.occurredAt, new Date(now().getTime() - 86_400_000)),
            ),
          );
        // The house rules are read every turn, so a founder's change holds from the next turn.
        leadCase = {
          ...leadCase,
          repliesToday: replies?.total ?? 0,
          houseRules: await readHouseRules(scope),
        };
        const waiting = await repairsAwaitingLandlord(scope, owner.partyId, now());
        if (waiting.length) {
          const landlordRepairs: NonNullable<typeof leadCase.landlordRepairs> = [];
          for (const repair of waiting) {
            const standing = await quoteLinkStandingOf(scope, repair.jobId, now(), []);
            landlordRepairs.push({
              quoteRef: repair.quoteId,
              title: repair.title,
              home: repair.home,
              tenantIn: tenantDayWords(repair.days),
              days: repair.days,
              chased: repair.chased,
              ...(standing.standing !== 'none' ? { link: standing.standing } : {}),
            });
          }
          leadCase = { ...leadCase, landlordRepairs };
        }
        if (!leadCase.jobId || leadCase.state === 'not_serviceable') return leadCase;
        const jobId = leadCase.jobId;
        const [job] = await scope.tx
          .select({ stage: schema.jobs.stage })
          .from(schema.jobs)
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
        const quote = await loadQuoteForJob(scope, jobId);
        const version = quote ? await lastSentQuote(scope, quote.quoteId) : null;
        const sent = version !== null;
        const stage = job?.stage;
        const state =
          stage === 'not_serviceable'
            ? 'not_serviceable'
            : stage === 'accepted' || stage === 'scheduled'
              ? 'booked'
              : stage === 'in_progress' || stage === 'verifying' || stage === 'done' || stage === 'closed'
                ? 'post_job'
                : sent
                  ? 'quoted'
                  : leadCase.state;
        // A revision still waiting for a person is read past the pending-input fence `loadQuoteForJob`
        // keeps: her message being answered does not hide that the new link is still to come.
        const revising = !!(await waitingRevision(scope, jobId));
        // Only an accepted job carries a handyman's name into the case (ruling 276).
        const accepted = (await handymenOf(scope, jobId)).accepted;
        // Where her link stands, as her page would answer her once this turn's reply has gone: the
        // desk never sends her to a link that will not let her book.
        const link = quote
          ? await quoteLinkStandingOf(
              scope,
              jobId,
              now(),
              await answeredTurns(scope, owner.conversationId, leadCase.answering),
            )
          : null;
        const checking = !!quote && !sent && (await jobAwaitsReview(scope, jobId));
        const tenantsRepair = await isTenantsRepair(scope, jobId, owner.partyId);
        const payer = quote && !tenantsRepair ? await payerNameOfJob(scope, jobId) : null;
        const nameLocked = quote && !tenantsRepair ? await payerNameLockOf(scope, jobId) : null;
        return {
          ...leadCase,
          state,
          ...(tenantsRepair ? { tenantRepair: { priceSentToLandlord: sent } } : {}),
          handyman: { accepted: firstNameOf(accepted) },
          ...(job ? { jobStage: job.stage } : {}),
          quote: quote
            ? {
                ref: quote.quoteId,
                status: state === 'booked' || state === 'post_job' ? 'accepted' : sent ? 'sent' : 'draft',
                ...(link && link.standing !== 'none' && sent && !tenantsRepair
                  ? { link: link.standing }
                  : {}),
                ...(revising && sent ? { revising: true } : {}),
                ...(payer || nameLocked
                  ? { nameOnQuote: { name: payer?.name ?? '', ...(nameLocked ? { locked: true } : {}) } }
                  : {}),
                ...(checking ? { checking: true as const } : {}),
              }
            : leadCase.quote,
        };
      });
    },
    ports(file, c): LeadPorts {
      return {
        landlordChanges: landlordChangePorts(db, context, file.id, now, papers),
        serviceArea: (postcode) => withBusiness(db, context, (scope) => isInServiceArea(scope, postcode)),
        outOfAreaLine: (postcode) =>
          withBusiness(db, context, async (scope) => {
            if (await isInServiceArea(scope, postcode)) return null;
            return outOfAreaWords(districtOf(postcode), await readServiceAreas(scope));
          }),
        checkArea: (place) =>
          withBusiness(db, context, async (scope) => {
            const found = await checkServiceArea(scope, place);
            return {
              ...found,
              outOfAreaLine:
                found.status === 'not_covered' && found.matched
                  ? outOfAreaWords(found.matched.value, await readServiceAreas(scope))
                  : null,
            };
          }),
        // Under customer picks Handy's own price goes out whoever is free to do the job. The one draft
        // that waits is for a job no handyman fits: the reply promises no time, nobody is asked to
        // place it, and the unsent-quote sweep sends it once somebody does.
        coverage: async () =>
          !!c.jobId && !(await withBusiness(db, context, (scope) => nobodyEligible(scope, c.jobId!, now()))),
        // The wait line for a draft a handyman has to price: decided in code from the draft, the
        // working clock and whether anybody can take the job. Null for a quote that sends itself.
        // The wait lines promise the reader a price, which a tenant is never sent.
        quoteWait: async ({ versionId, covered }) =>
          c.jobId
            ? withBusiness(db, context, async (scope) =>
                (await isTenantsRepair(scope, c.jobId!, await partyOfCase(scope, file.id)))
                  ? null
                  : quoteWaitFor(scope, { jobId: c.jobId!, versionId, covered }, now()),
              )
            : null,
        tenantsRepair: async () => {
          if (!c.jobId) return false;
          await placeTreeHome(file, c.jobId);
          return withBusiness(db, context, async (scope) =>
            isTenantsRepair(scope, c.jobId!, await partyOfCase(scope, file.id)),
          );
        },
        homeUnproven: async () => {
          if (!c.jobId) return false;
          await placeTreeHome(file, c.jobId);
          return withBusiness(db, context, async (scope) => homeUnprovenOf(scope, c.jobId!));
        },
        // The approved quote that has not gone, sent now as the turn's reply through the one
        // delivery path (@handy-os/quoting `deliverQuoteNow`): composed, retried, keyed by version.
        ...(quoteDelivery
          ? {
              deliverQuote: async ({ answer }) => {
                const jobId = c.jobId;
                if (!jobId) return null;
                const standing = await withBusiness(db, context, async (scope) => {
                  await assertCurrent?.(scope);
                  // The landlord's price is never this chat's reply: its queued send carries it.
                  if (await isTenantsRepair(scope, jobId, await partyOfCase(scope, file.id))) return null;
                  const version = await unsentApprovedVersion(scope, jobId);
                  if (!version) return null;
                  const [owner] = await scope.tx
                    .select({ conversationId: schema.caseFiles.conversationId })
                    .from(schema.caseFiles)
                    .where(
                      and(
                        eq(schema.caseFiles.businessId, scope.businessId),
                        eq(schema.caseFiles.id, file.id),
                      ),
                    );
                  return {
                    ...version,
                    answering: owner ? await answeredTurns(scope, owner.conversationId, c.answering) : [],
                  };
                });
                if (!standing) return null;
                return deliverQuoteNow(db, context, {
                  providers: quoteDelivery.providers,
                  ...(quoteDelivery.publicSiteOrigin
                    ? { publicSiteOrigin: quoteDelivery.publicSiteOrigin }
                    : {}),
                  ...(quoteDelivery.compose ? { compose: quoteDelivery.compose } : {}),
                  pageStart: instantPageWhen,
                  now: now(),
                  jobId,
                  quoteId: standing.quoteId,
                  versionId: standing.versionId,
                  answering: standing.answering,
                  answer,
                });
              },
            }
          : {}),
        transitionStage: async (to) => {
          if (!c.jobId) throw new Error('the case has no job to transition');
          await withBusiness(db, context, async (scope) => {
            await assertCurrent?.(scope);
            return transitionJobStage(scope, {
              jobId: c.jobId!,
              to,
              by: systemActor('lead'),
              evidence: `case:${file.id}`,
              at: now(),
              ...(to === 'not_serviceable' ? { columns: { closedAt: now() } } : {}),
            });
          });
        },
        autonomy: (action) =>
          withBusiness(db, context, async (scope) =>
            autonomyLevel(scope, action, await caseSegment(scope, file.id)),
          ),
        knowledge: () => withBusiness(db, context, (scope) => approvedKnowledge(scope, now())),
        knowledgeGap: ({ question, note }) =>
          withBusiness(db, context, (scope) =>
            recordKnowledgeGap(scope, { question, note, asked: true }, systemActor('lead'), now()).then(
              () => undefined,
            ),
          ),
        nameQuote: async ({ name, organisation }) => {
          if (!c.jobId) return { ok: false, reason: 'not_found' };
          return withBusiness(db, context, (scope) =>
            setPayerName(scope, {
              jobId: c.jobId!,
              name,
              kind: organisation ? 'org' : 'person',
              createdFrom: 'whatsapp',
              by: systemActor('lead'),
            }),
          );
        },
        recordHomeIssue: ({ issue, title, propertyId, issueId, alone }) =>
          withBusiness(db, context, async (scope) => {
            const by = systemActor('lead');
            const jobId = c.jobId;
            const [owner] = await scope.tx
              .select({ partyId: schema.caseFiles.partyId })
              .from(schema.caseFiles)
              .where(
                and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.id, file.id)),
              );
            if (!owner) return;
            if (issue === 'returned') {
              // The chat's own job carries the repair, handed to the landlord as any tenant's is.
              if (issueId && c.jobId)
                await reopenSortedIssue(scope, {
                  issueId,
                  tenantPartyId: owner.partyId,
                  propertyId,
                  jobId: c.jobId,
                  by,
                });
              return;
            }
            const kept = await recordHomeIssue(scope, {
              tenantPartyId: owner.partyId,
              propertyId,
              kind: issue,
              title,
              jobId: issue === 'sorted' ? jobId : null,
              by,
              now: now(),
            });
            // A sorted issue needs no repair: the job opened for the report closes while it has no price.
            const [open] =
              kept && issue === 'sorted' && alone && jobId
                ? await scope.tx
                    .select({ stage: schema.jobs.stage })
                    .from(schema.jobs)
                    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)))
                : [];
            if (kept && jobId && open && ['enquiry', 'scoping', 'chat_scoping'].includes(open.stage))
              await transitionJobStage(scope, {
                jobId,
                to: 'cancelled',
                by,
                evidence: `home_issue:${kept.issueId}`,
                at: now(),
              }).catch((error: unknown) => {
                if (!(error instanceof JobStageRefusedError)) throw error;
              });
          }),
        readProductLink: readLink,
        readQuote: (ref) =>
          readQuote(db, context, ref, now(), !!c.landlordRepairs?.some((r) => r.quoteRef === ref), file.id),
        handymen: () =>
          withBusiness(db, context, async (scope) => {
            const [customer] = await scope.tx
              .select({ name: schema.parties.displayName })
              .from(schema.caseFiles)
              .innerJoin(
                schema.parties,
                and(
                  eq(schema.parties.businessId, schema.caseFiles.businessId),
                  eq(schema.parties.id, schema.caseFiles.partyId),
                ),
              )
              .where(
                and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.id, file.id)),
              );
            return { ...(await handymenOf(scope, c.jobId)), customer: customer?.name ?? null };
          }),
        readCaseNotes: async (caseId) => {
          if (caseId !== file.id) return [];
          return withBusiness(db, context, async (scope) => {
            const stored = await loadCaseFile(scope, caseId);
            return stored
              ? [
                  ...stored.file.held.flatMap((item) => item.notes),
                  ...stored.file.releases.map((release) =>
                    JSON.stringify({
                      itemId: release.itemId,
                      asked: release.asked,
                      answer: release.words,
                      approver: release.approver,
                      at: release.at,
                    }),
                  ),
                ]
              : [];
          });
        },
        proposeSlots: ({ jobId, within }) =>
          proposeSlots(db, context, jobId ?? file.contactJobId ?? null, within, now()),
        gate: (brief, c) => {
          const result = gate(GATE_TAXONOMY, gateBriefOf({ ...c, brief }));
          return { pass: result.verdict === 'pass', missing: result.missing.map((field) => field.key) };
        },
      };
    },
    async openCase(file, turn, note) {
      await withBusiness(db, context, async (scope) => {
        await assertCurrent?.(scope);
        const [source] = await scope.tx
          .select({ conversationId: schema.caseFiles.conversationId })
          .from(schema.caseFiles)
          .where(and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.id, file.id)))
          .for('update');
        if (!source) throw new Error('the source case is missing');
        const hex = createHash('sha256').update(`${file.id}:${turn.id}:new_job`).digest('hex');
        const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
        if (await loadCaseFile(scope, id)) return;
        const party = file.parties.find((p) => p.personId === turn.partyId);
        if (!party) throw new Error('the customer is missing');
        const by = systemActor('lead-new-case');
        const opened = open(
          {
            identity: {
              ok: true,
              personId: party.personId,
              customerId: null,
              role: party.role,
              isNew: false,
              canonical: party.canonical,
              propertyId: null,
              landlordId: null,
              name: party.name,
            },
            channel: turn.channel,
            address: party.canonical.slice(party.canonical.indexOf(':') + 1),
            firstTurn: { at: turn.at, channel: turn.channel, kind: 'text', body: turn.body, media: [] },
          },
          {
            now,
            newId: (prefix) => (prefix === 'case' ? id : prefix === 'turn' ? turn.id : `${prefix}_${id}`),
          },
        );
        if (!opened.ok) throw new Error(opened.reason);
        const { jobId } = await openEnquiryJob(scope, { customerPartyId: party.personId, by });
        opened.value.contactJobId = jobId;
        opened.value.job.type = note;
        await noteLetHomeWork(
          scope,
          { file: opened.value, partyId: party.personId, jobId },
          { turnId: turn.id, by, now: now() },
        );
        await createCaseFile(scope, {
          file: opened.value,
          conversationId: source.conversationId,
          partyId: party.personId,
          jobId,
          by,
        });
      });
    },
    async recordGate(file, turn, decision) {
      await withBusiness(db, context, async (scope) => {
        if (await loggedAlready(scope, file.id, [gateKey(turn, decision)])) return;
        await writeGate(scope, file.id, turn, decision, now());
      });
    },
    async recordDecisions(file, turn, decisions) {
      await withBusiness(db, context, async (scope) => {
        const keys = decisions.map((d) => decisionKey(turn, d));
        if (await loggedAlready(scope, file.id, keys)) return;
        await writeDecisions(scope, file.id, turn, decisions, now());
      });
    },
    // A turn's whole log in one transaction: a retried turn finds none of a failed attempt's.
    async recordTurn(file, turn, entries) {
      await withBusiness(db, context, async (scope) => {
        // A turn whose loop ran again (a gate the quoter reopened, then ready again) logs the gate
        // more than once: each after the first is numbered, the same on a retry (the sweep's live run,
        // 26 Oct 2026, failed three desk turns on a second `gate.verdict` under one key).
        const seen = new Map<string, number>();
        const gateKeys = entries.map((entry) => {
          if (entry.kind === 'decisions') return null;
          const key = gateKey(turn, entry.decision);
          const n = (seen.get(key) ?? 0) + 1;
          seen.set(key, n);
          return n === 1 ? key : `${key}.${n}`;
        });
        const keys = entries.flatMap((entry, i) =>
          entry.kind === 'decisions' ? entry.decisions.map((d) => decisionKey(turn, d)) : [gateKeys[i]!],
        );
        if (await loggedAlready(scope, file.id, keys)) return;
        for (const [i, entry] of entries.entries())
          await (entry.kind === 'decisions'
            ? writeDecisions(
                scope,
                file.id,
                { ...turn, configVersion: entry.configVersion, skill: entry.skill },
                entry.decisions,
                now(),
              )
            : writeGate(scope, file.id, turn, entry.decision, now(), gateKeys[i]!));
      });
    },
  };
}

type LoggedTurn = { turnId: string | null; runId: string; jobId: string | null };

async function writeGate(
  scope: BusinessScope,
  caseFileId: string,
  turn: LoggedTurn,
  decision: LeadGateRecord,
  at: Date,
  key = gateKey(turn, decision),
) {
  return recordGateDecision(scope, {
    ...decision,
    caseFileId,
    jobId: turn.jobId,
    turnId: turn.turnId,
    runId: turn.runId,
    rationale:
      decision.kind === 'reopen'
        ? "the quoter's high-impact questions reopened the gate"
        : `the gate ${decision.result.verdict === 'pass' ? 'passed' : 'failed'}: ${decision.result.reason}`,
    autonomy: 'auto',
    at,
    idempotencyKey: key,
  });
}

async function writeDecisions(
  scope: BusinessScope,
  caseFileId: string,
  turn: LoggedTurn & { configVersion: number; skill?: SkillId },
  decisions: LeadDecision[],
  at: Date,
): Promise<void> {
  for (const d of decisions) {
    await recordAgentDecision(scope, {
      caseFileId,
      turnId: turn.turnId,
      jobId: turn.jobId,
      runId: turn.runId,
      agent: 'lead',
      ...(turn.skill ? { skill: turn.skill } : {}),
      action: d.action,
      tool: d.tool,
      arguments: { ...d.arguments, configVersion: turn.configVersion },
      rationale: oneLine(d.rationale, d.action),
      autonomy: d.autonomy,
      at,
      idempotencyKey: decisionKey(turn, d),
    });
  }
}

const gateKey = (turn: LoggedTurn, decision: LeadGateRecord) =>
  `${turn.turnId ?? turn.runId}:gate.${decision.kind}`;
const decisionKey = (turn: LoggedTurn, decision: LeadDecision) =>
  `${turn.turnId ?? turn.runId}:${decision.step}`;

/**
 * Whether an earlier attempt at the turn already committed this write: then a retry neither repeats
 * it nor extends it. Only the write's own keys count, so the decisions the desk logs before the turn
 * loop (a date change, a call offer's answer) never hide the loop's log that follows them.
 */
async function loggedAlready(
  scope: BusinessScope,
  caseFileId: string,
  keys: readonly string[],
): Promise<boolean> {
  if (!keys.length) return false;
  const [prior] = await scope.tx
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.subjectId, caseFileId),
        eq(schema.events.type, 'agent.decided'),
        inArray(
          schema.events.idempotencyKey,
          keys.map((key) => `agent.decided:${key}`),
        ),
      ),
    )
    .limit(1);
  return !!prior;
}

/**
 * A nudge falling due (./dbos/lead-nudges.ts): the conversation is read, and if nobody has written
 * since the agent's message the schedule runs from, the lead agent's nudge turn runs and the
 * conversation is saved. Anything inbound since but a landlord's join message, and the nudge is skipped:
 * the schedule ends.
 */
export function leadNudgeDue(
  db: Database,
  context: BusinessContext,
  deskOf: () => Desk,
  now: () => Date = () => new Date(),
): (due: LeadNudgeDue) => Promise<LeadNudgeResult> {
  return async ({ caseFileId, fromTurnId, nudge, workingHoursOnly }) => {
    const defer = () => ({ deferUntil: now().getTime() + workingHoursDelayMs(now(), 0) });
    if (workingHoursOnly && !isWithinClock(now(), SOCIABLE_HOURS)) return defer();
    const held = await withBusiness(db, context, async (scope) => {
      const stored = await loadCaseFile(scope, caseFileId);
      if (!stored) return null;
      // A schedule outlives an erasure or a retention sweep of its conversation. A redacted record is
      // never written again, and redaction put its placeholder words where the record kept its job
      // id, so a nudge turn on it would read a job by those words.
      const [row] = await scope.tx
        .select({ redactedAt: schema.caseFiles.redactedAt })
        .from(schema.caseFiles)
        .where(and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.id, caseFileId)));
      if (row?.redactedAt) return null;
      // The record of turns, not the conversation's copy: a message still in its quiet window is
      // on the record before the desk has put it on the conversation.
      const [sent] = await scope.tx
        .select({ occurredAt: schema.turns.occurredAt })
        .from(schema.turns)
        .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, fromTurnId)));
      if (!sent) return null;
      const [answered] = await scope.tx
        .select({ id: schema.turns.id })
        .from(schema.turns)
        .where(
          and(
            eq(schema.turns.businessId, scope.businessId),
            eq(schema.turns.conversationId, stored.conversationId),
            eq(schema.turns.direction, 'inbound'),
            notLandlordJoin,
            gt(schema.turns.occurredAt, sent.occurredAt),
          ),
        )
        .limit(1);
      return answered ? null : stored;
    });
    if (!held) return 'skipped';
    const from = held.file.turns.findIndex((t) => t.id === fromTurnId);
    if (from < 0 || held.file.turns.slice(from + 1).some((t) => t.direction === 'inbound')) return 'skipped';
    let result;
    try {
      result = await deskOf().nudge(held.file, { fromTurnId, nudge, workingHoursOnly });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'stale_desk_input') return 'skipped';
      throw error;
    }
    await withBusiness(db, context, (scope) =>
      saveCaseFile(scope, held, { by: systemActor('lead-nudge'), runId: result.runId, now: now() }),
    );
    if (!result.delivered && workingHoursOnly && !isWithinClock(now(), SOCIABLE_HOURS)) return defer();
    return result.delivered ? 'sent' : 'skipped';
  };
}

/**
 * Ben marked a case scoped (`case.scoped`, PRD.md requirement 12): the lead agent's scoped turn runs
 * on the conversation and it is saved, so the gate passes on the mark and the draft starts. A case no
 * longer marked, or past the gate, is skipped: its mark was taken off or it has moved on.
 */
export function leadScopedTurn(
  db: Database,
  context: BusinessContext,
  deskOf: (assertCurrent: (scope: BusinessScope) => Promise<void>) => Desk,
  now: () => Date = () => new Date(),
): (caseFileId: string, releasedItemId?: string) => Promise<'ran' | 'skipped'> {
  return async (caseFileId, releasedItemId) => {
    const held = await withBusiness(db, context, async (scope) => {
      const stored = await loadCaseFile(scope, caseFileId);
      const party = stored?.file.parties[0];
      if (stored && party)
        await syncControl(scope, stored.file, party.personId, stored.conversationId, now());
      return stored;
    });
    if (!held) return 'skipped';
    if (releasedItemId) {
      if (!held.file.releases.some((r) => r.itemId === releasedItemId)) return 'skipped';
    } else {
      if (!held.file.benMarkedScoped) return 'skipped';
      if (held.file.stage !== 'first_contact' && held.file.stage !== 'scoping') return 'skipped';
    }
    const assertCurrent = deskInputGuard(
      { assertCurrent: async () => {} },
      { held, turnIds: [], holder: 'lead-scoped' },
    );
    try {
      await withBusiness(db, context, assertCurrent);
      const desk = deskOf(assertCurrent);
      const result = releasedItemId
        ? await desk.released(held.file, releasedItemId)
        : await desk.scoped(held.file);
      await withBusiness(db, context, async (scope) => {
        await assertCurrent(scope);
        await saveCaseFile(scope, held, { by: systemActor('lead-scoped'), runId: result.runId, now: now() });
      });
    } catch (error) {
      if (!releasedItemId && error instanceof Error && 'code' in error && error.code === 'stale_desk_input')
        return 'skipped';
      throw error;
    }
    return 'ran';
  };
}

export async function startApprovedReplyNudges(
  db: Database,
  context: BusinessContext,
  input: {
    caseFileId: string;
    fromTurnId: string;
    afterNudge?: number;
    answers?: boolean;
    sourceTurnIds?: string[];
  },
  nudges: LeadNudges,
  now: Date,
): Promise<void> {
  const stored = await withBusiness(db, context, (scope) => loadCaseFile(scope, input.caseFileId));
  const turn = stored?.file.turns.find((t) => t.id === input.fromTurnId);
  const party = stored?.file.parties.find((p) => p.personId === turn?.partyId);
  if (!stored || !turn || !party) throw new Error('the approved reply has no case, turn or party');
  const lead = leadAgentFor(db, context, () => now, nudges);
  const jobId = stored.file.contactJobId ?? stored.jobId;
  // An approved reply that handed a held chat back restarts the reminders from the handback, even when
  // the model did not count it as answering a request.
  if (jobId)
    await lead.quoteAnswered!(stored.file, {
      jobId,
      turnId: turn.id,
      answers: !!input.answers,
      ...(input.sourceTurnIds?.length ? { sources: input.sourceTurnIds } : {}),
    });
  const current = leadCaseOf(stored.file, turn, party, { now, jobId });
  const config = await lead.config((await lead.enrich!(stored.file, current)).state);
  if (config && config.nudges.length > (input.afterNudge ?? 0))
    await lead.nudges!.sent(stored.file, {
      turnId: turn.id,
      sentAt: turn.at,
      nudges: config.nudges,
      ...(input.afterNudge ? { afterNudge: input.afterNudge } : {}),
    });
}
