/**
 * The pay a handyman agreed to take a job at: written once, here, and read from here by the Feed
 * after he takes a job, Work, Day, the desk, his statements and Ben's sign-off.
 *
 * A row is written when the job becomes his (`assignLead`) and again when the customer approves a new
 * quote version while he holds it. It is worked out fresh from the job's approved version by that
 * version's own pay rule (quoting's `workPayOfVersion`, with the pay tiers in packages/domain), plus the route
 * band the booking charged and the welcome gift's pay. Materials are repaid at cost from receipts
 * outside it, and the time a job really took never moves it: nothing is paid by the hour.
 *
 * On a team day (HAO-876) the partner holds the job's second part as its `specialist` assignment, and
 * each of the two agrees to their own lines alone (`TeamShare`).
 *
 * Nothing is posted here. A payout is approved at the live row by `signOffJob`; whether it is owed,
 * sending or paid is read from the payout and the ledger, never stored on the row.
 */
import {
  partyActor,
  systemActor,
  type Actor,
  type AgreedPayBasis,
  type AssignmentRole,
  type PayRule,
  type WelcomeGiftGrant,
} from '@handy-os/contracts';
import { vatWithin } from '@handy-os/domain';
import { appendEvent, DuplicateEventError, schema, uuidOfKey, type BusinessScope } from '@handy-os/db';
import { raiseAnomaly } from '@handy-os/desk';
import {
  dateRoutePayPence,
  isServiceOptionLine,
  optionsAddedAfterBooking,
  serviceOptionOfLine,
  loadCurrentQuoteVersions,
  loadQuoteVersion,
  workPayOfVersion,
  type QuoteVersionView,
} from '@handy-os/quoting';
import { and, asc, desc, eq, gt, gte, inArray, isNull, like, lte, max, or, sql } from 'drizzle-orm';
import { loadCheckout, loadPaidCheckout } from './checkout';

const { agreedPay, assignments, checkouts, events, jobParts, jobs, quoteLines } = schema;

/** What a version's own pay rule works out for a lead, before it is written. */
export interface WorkedOutPay {
  labourPence: number;
  routeBandPence: number;
  giftPence: number;
  payRule: PayRule;
  payRuleVersion: number;
}

export const totalOf = (pay: Pick<WorkedOutPay, 'labourPence' | 'routeBandPence' | 'giftPence'>): number =>
  pay.labourPence + pay.routeBandPence + pay.giftPence;

/**
 * His pay on an approved version: the lines the customer kept by the version's own rule, the route
 * band, and the gift. Null on a version not approved (unless previewed) or one that names no pay rule. Receipts on the
 * quote's materials are left out of the labour: they are repaid at cost at sign-off.
 */
export function workOutPay(
  version: QuoteVersionView | null | undefined,
  gift: WelcomeGiftGrant | null = null,
  /** A version still waiting on the customer, or one the customer paid for and Ben has replaced since. */
  preview = false,
  /** The route band the settled checkout charged, when it kept its own: it replaces the version's latest choice. */
  routeBand: { bandPence: number; vatPence: number } | null = null,
): WorkedOutPay | null {
  if (!version || (version.status !== 'approved' && !preview)) return null;
  const work = workPayOfVersion(version, gift);
  if (!work) return null;
  const versionBandPence = dateRoutePayPence(version.pricing);
  return {
    ...work,
    routeBandPence: routeBand ? routeBand.bandPence - routeBand.vatPence : versionBandPence,
  };
}

/**
 * What Handy adds so the work he does alone on a day pays him the floor he was granted: the floor less
 * the labour and gift of the same row. The route band and receipts are never in it. Worked out where it
 * is read and written, never stored, so it shrinks as the work he is paid for grows.
 */
export const topUpOf = (floorPence: number, work: Pick<WorkedOutPay, 'labourPence' | 'giftPence'>): number =>
  Math.max(0, floorPence - work.labourPence - work.giftPence);

/**
 * One handyman's share of a team day's job (HAO-876). While a partner holds the job's second part (a
 * live `specialist` assignment), the partner agrees to the lines of that part alone, and the lead to
 * every other line with the route band and the gift, which the lead's booking was sold with. Lines are
 * known by their key, which every version of a quote keeps, so a later version splits the same way and
 * a line new to the job is the lead's.
 */
export interface TeamShare {
  role: 'lead' | 'partner';
  partnerLineKeys: ReadonlySet<string>;
}

/**
 * The share a lead or a partner agrees to on this job, or null when no partner holds a part of it and
 * the lead agrees to the whole job.
 */
export async function teamShareOf(
  scope: BusinessScope,
  jobId: string,
  role: AssignmentRole,
): Promise<TeamShare | null> {
  const [part] = await scope.tx
    .select({ lineIds: jobParts.lineIds })
    .from(jobParts)
    .innerJoin(
      assignments,
      and(
        eq(assignments.businessId, jobParts.businessId),
        eq(assignments.jobId, jobParts.jobId),
        eq(assignments.contractorPartyId, jobParts.partnerPartyId),
        eq(assignments.role, 'specialist'),
        isNull(assignments.releasedAt),
      ),
    )
    .where(and(eq(jobParts.businessId, scope.businessId), eq(jobParts.jobId, jobId)));
  if (!part) return null;
  const keys = await scope.tx
    .select({ lineKey: quoteLines.lineKey })
    .from(quoteLines)
    .where(and(eq(quoteLines.businessId, scope.businessId), inArray(quoteLines.id, part.lineIds)));
  return {
    role: role === 'specialist' ? 'partner' : 'lead',
    partnerLineKeys: new Set(keys.map((key) => key.lineKey)),
  };
}

/** The version as one handyman's share of it: the partner's lines, or every line but those. */
function shareOfVersion(version: QuoteVersionView, share: TeamShare | null): QuoteVersionView {
  if (!share) return version;
  const partners = share.role === 'partner';
  const lines = version.lines.filter((line) => share.partnerLineKeys.has(line.lineKey) === partners);
  return lines.length === version.lines.length ? version : { ...version, lines };
}

/**
 * What a share of a version works out to: the lead's with the band and gift given, the partner's with
 * neither, each at the version's own pay rule, so each part meets its own visit minimum.
 */
export function workOutSharePay(
  version: QuoteVersionView | null | undefined,
  share: TeamShare | null,
  gift: WelcomeGiftGrant | null = null,
  preview = false,
  routeBand: { bandPence: number; vatPence: number } | null = null,
): WorkedOutPay | null {
  if (!version) return null;
  const partner = share?.role === 'partner';
  return workOutPay(
    shareOfVersion(version, share),
    partner ? null : gift,
    preview,
    partner ? { bandPence: 0, vatPence: 0 } : routeBand,
  );
}

export interface AgreedPayRow {
  id: string;
  assignmentId: string;
  jobId: string;
  contractorPartyId: string;
  quoteVersionId: string;
  labourPence: number;
  routeBandPence: number;
  giftPence: number;
  /** The floor Handy granted this assignment, or 0: the top-up below follows it. */
  floorPence: number;
  /** Handy's top-up of a lone visit, part of `totalPence`. */
  topUpPence: number;
  totalPence: number;
  basis: AgreedPayBasis;
  payRule: PayRule;
  payRuleVersion: number;
  /** 1 for his first row of the assignment, then one more for each: the order the rows were agreed in. */
  revision: number;
  agreedAt: Date;
}

const rowOf = (row: typeof agreedPay.$inferSelect): AgreedPayRow => ({
  id: row.id,
  assignmentId: row.assignmentId,
  jobId: row.jobId,
  contractorPartyId: row.contractorPartyId,
  quoteVersionId: row.quoteVersionId,
  labourPence: row.labourPence,
  routeBandPence: row.routeBandPence,
  giftPence: row.giftPence,
  floorPence: row.floorPence,
  topUpPence: topUpOf(row.floorPence, row),
  totalPence: row.labourPence + row.routeBandPence + row.giftPence + topUpOf(row.floorPence, row),
  basis: row.basis,
  payRule: row.payRule,
  payRuleVersion: row.payRuleVersion,
  revision: row.revision,
  agreedAt: row.agreedAt,
});

/**
 * The newest row of an assignment, or null: by its revision, never a clock. Two rows can share a
 * moment, and a return to an earlier amount is still the newer row.
 */
async function newestRow(scope: BusinessScope, assignmentId: string): Promise<AgreedPayRow | null> {
  const [row] = await scope.tx
    .select()
    .from(agreedPay)
    .where(and(eq(agreedPay.businessId, scope.businessId), eq(agreedPay.assignmentId, assignmentId)))
    .orderBy(desc(agreedPay.revision))
    .limit(1);
  return row ? rowOf(row) : null;
}

/**
 * The route band a checkout charged. Its own recorded choice when it kept one; for a checkout opened
 * before that, the choice the version held when it opened (the newest recorded before it: the older
 * writer recorded a choice only when it changed). Null when the record cannot prove the band: a choice
 * is recorded only after the checkout opened, or the version holds a band no event ever recorded. The
 * caller then uses the paid version's own standing choice and tells Ben.
 */
async function routeBandOf(
  scope: BusinessScope,
  versionId: string,
  checkoutId: string,
  vatRateBps: number,
): Promise<{ bandPence: number; vatPence: number } | null> {
  const asBand = (payload: { bandPence: number; vatPence?: number } | undefined) =>
    payload
      ? {
          bandPence: payload.bandPence,
          // An event recorded before VAT was kept on it holds the gross band; the VAT inside it is what the
          // checkout's own lines were charged at.
          vatPence: payload.vatPence ?? vatWithin(payload.bandPence, vatRateBps),
        }
      : null;
  const [recorded] = await scope.tx
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'quote.date_route_chosen'),
        eq(events.idempotencyKey, `quote.date_route_chosen:${versionId}:${checkoutId}`),
      ),
    );
  const own = asBand(recorded?.payload as { bandPence: number; vatPence?: number } | undefined);
  if (own) return own;
  const [opened] = await scope.tx
    .select({ seq: events.seq })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'checkout.opened'),
        eq(events.subjectId, checkoutId),
      ),
    );
  const chosenEvents = await scope.tx
    .select({ seq: events.seq, payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'quote.date_route_chosen'),
        eq(events.subjectId, versionId),
      ),
    )
    .orderBy(desc(events.seq));
  const before = opened ? chosenEvents.find((event) => event.seq < opened.seq) : undefined;
  if (before) return asBand(before.payload as { bandPence: number; vatPence?: number });
  // No choice was recorded before it opened. The older writer recorded a choice only when it changed, so a
  // version with none ever recorded and none held held none; one with choices recorded only later (an
  // unchanged one was skipped before them), or holding one never recorded, cannot be proved.
  if (chosenEvents.length) return null;
  const [version] = await scope.tx
    .select({ pricing: schema.quoteVersions.pricing })
    .from(schema.quoteVersions)
    .where(
      and(eq(schema.quoteVersions.businessId, scope.businessId), eq(schema.quoteVersions.id, versionId)),
    );
  return dateRoutePayPence(version?.pricing) > 0 ? null : { bandPence: 0, vatPence: 0 };
}

/** Whether the customer accepted more work on the job after this checkout was paid. */
async function acceptedAfterPaying(
  scope: BusinessScope,
  checkoutId: string,
  jobId: string,
): Promise<string | null> {
  const [paidEvent] = await scope.tx
    .select({ seq: events.seq })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'checkout.paid'),
        eq(events.subjectId, checkoutId),
      ),
    );
  if (!paidEvent) return null;
  const [later] = await scope.tx
    .select({ versionId: events.subjectId })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.jobId, jobId),
        gt(events.seq, paidEvent.seq),
        or(
          and(
            eq(events.type, 'quote.version_approved'),
            like(events.idempotencyKey, 'quote.version_accepted:%'),
          ),
          and(
            eq(events.type, 'quote.service_options_chosen'),
            like(events.idempotencyKey, 'quote.service_options_chosen:%:%'),
          ),
        ),
      ),
    )
    .orderBy(desc(events.seq))
    .limit(1);
  return later?.versionId ?? null;
}

/**
 * The work a settled checkout was paid for, out of its version as it stands: the version is changed in
 * place, so a second checkout can add its options to it before the first one settles, and a booked
 * add-on joins it afterwards. A checkout is paid for the options it opened with (the ones chosen
 * right after it opened) and, unless it is the work of a later placement, not for what was bought
 * after booking: each of those is agreed on its own purchase.
 */
async function paidSelection(
  scope: BusinessScope,
  checkoutId: string,
  jobId: string,
  version: QuoteVersionView,
  withoutLaterPurchases: boolean,
): Promise<QuoteVersionView> {
  const [chosen] = await scope.tx
    .select({ seq: events.seq })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'quote.service_options_chosen'),
        eq(events.idempotencyKey, `quote.service_options_chosen:${version.id}`),
      ),
    );
  let ownsOptions = true;
  if (chosen) {
    const [opener] = await scope.tx
      .select({ checkoutId: events.subjectId })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.type, 'checkout.opened'),
          eq(events.jobId, jobId),
          sql`${events.seq} < ${chosen.seq}`,
        ),
      )
      .orderBy(desc(events.seq))
      .limit(1);
    // The checkout that opened with them, and one opened after them (a replacement of it, which must name
    // the same options and charges them): not one opened before they were chosen.
    ownsOptions = !opener || opener.checkoutId === checkoutId;
    if (!ownsOptions) {
      const [own] = await scope.tx
        .select({ seq: events.seq })
        .from(events)
        .where(
          and(
            eq(events.businessId, scope.businessId),
            eq(events.type, 'checkout.opened'),
            eq(events.subjectId, checkoutId),
          ),
        );
      ownsOptions = own !== undefined && own.seq > chosen.seq;
    }
  }
  const later = withoutLaterPurchases ? new Set(optionsAddedAfterBooking(version)) : new Set<string>();
  const lines = version.lines.filter((line) => {
    if (!isServiceOptionLine(line)) return true;
    const option = serviceOptionOfLine(line);
    if (option && later.has(option)) return false;
    return ownsOptions || (option !== null && optionsAddedAfterBooking(version).includes(option));
  });
  return lines.length === version.lines.length ? version : { ...version, lines };
}

/** The options bought after an event of the job (on one version, or on any), each named by its purchase's record key. */
async function optionsBoughtAfter(
  scope: BusinessScope,
  jobId: string,
  versionId: string | null,
  afterSeq: number,
  upToSeq?: number,
): Promise<Set<string>> {
  const bought = await scope.tx
    .select({ key: events.idempotencyKey })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.jobId, jobId),
        eq(events.type, 'quote.service_options_chosen'),
        like(events.idempotencyKey, `quote.service_options_chosen:${versionId ?? '%'}:%`),
        gt(events.seq, afterSeq),
        ...(upToSeq === undefined ? [] : [lte(events.seq, upToSeq)]),
      ),
    );
  return new Set(bought.flatMap((row) => row.key.split(':')[2]?.split(',') ?? []));
}

/** The cause of the pay change of one option purchase on a version: the live write, the notice and catch-up all name it. */
export const optionPurchaseCause = (versionId: string, options: readonly string[]): string =>
  uuidOfKey(`quote.service_options_chosen:${versionId}:${options.join(',')}`);

/** What an acceptance works out to for a lead, before anything is written: the version, its pay, and the checkout it settled. */
export async function workOutAgreement(
  scope: BusinessScope,
  input: {
    jobId: string;
    quoteVersionId?: string;
    versionAsAccepted?: boolean;
    checkoutId?: string;
    exactCheckout?: boolean;
    /** Options bought later than the acceptance being worked out: its figure is without them. */
    exceptOptions?: ReadonlySet<string>;
    /** Those of them sold on the accepted version itself after it: a line its work did not hold, whatever paid for the name earlier. */
    soldOnVersion?: ReadonlySet<string>;
    /** A team day's lead or partner: their own lines alone (`TeamShare`). */
    share?: TeamShare | null;
  },
) {
  // A job that was paid for is agreed on what was paid for, whoever places the lead (Ben's placements
  // name no checkout); work the customer accepted since names its own version and stands as it is.
  const settled = input.checkoutId
    ? await loadCheckout(scope, input.checkoutId)
    : input.quoteVersionId
      ? null
      : await loadPaidCheckout(scope, input.jobId);
  const paid = settled?.status === 'paid' && settled.jobId === input.jobId ? settled : null;
  // Work the customer accepted after paying (extra work, options added after booking) is part of what a
  // lead placed later agrees to: the version she last accepted, never a desk edit or draft since, with the
  // paid checkout's band and gift.
  const grown =
    paid && !input.quoteVersionId && !input.exactCheckout
      ? await acceptedAfterPaying(scope, paid.id, input.jobId)
      : null;
  const paidVersion = paid ? await loadQuoteVersion(scope, grown ?? paid.quoteVersionId) : null;
  const named = input.quoteVersionId;
  // The checkout the job was paid on, which binds the work, band and gift of whatever version is agreed.
  const settledOn = paid ?? (await loadPaidCheckout(scope, input.jobId));
  const original = settledOn
    ? paidVersion?.id === settledOn.quoteVersionId
      ? paidVersion
      : await loadQuoteVersion(scope, settledOn.quoteVersionId)
    : null;
  const loaded = paid
    ? paidVersion
    : named
      ? await loadQuoteVersion(scope, named)
      : (await loadCurrentQuoteVersions(scope, [input.jobId])).get(input.jobId);
  let selected = loaded;
  if (settledOn && original && loaded) {
    if (loaded.id === original.id) {
      selected = await paidSelection(
        scope,
        settledOn.id,
        input.jobId,
        loaded,
        paid !== null && input.exactCheckout === true,
      );
    } else {
      // A later accepted version (extra work) is copied from the paid one, abandoned checkouts' options
      // included: it carries the options the checkout was paid for and those bought since, no others.
      const kept = new Set<string>(
        (await paidSelection(scope, settledOn.id, input.jobId, original, false)).lines.flatMap((line) => {
          const option = serviceOptionOfLine(line);
          return option ? [option] : [];
        }),
      );
      for (const option of await optionsBoughtAfter(scope, input.jobId, null, 0)) kept.add(option);
      selected = {
        ...loaded,
        lines: loaded.lines.filter((line) => {
          const option = serviceOptionOfLine(line);
          return !option || kept.has(option);
        }),
      };
    }
  }
  // Options bought after the acceptance being worked out are left out, but never one the settled checkout
  // itself was paid for and the accepted version carried on: one sold on that version afterwards (the work
  // having dropped it) is a different sale, whoever paid for the name before.
  const paidFor = new Set<string>();
  if (settledOn && original && input.exceptOptions?.size)
    for (const line of (await paidSelection(scope, settledOn.id, input.jobId, original, true)).lines) {
      const option = serviceOptionOfLine(line);
      if (option && !input.soldOnVersion?.has(option)) paidFor.add(option);
    }
  const version =
    selected && input.exceptOptions?.size
      ? {
          ...selected,
          lines: selected.lines.filter((line) => {
            const option = serviceOptionOfLine(line);
            return !(option && input.exceptOptions!.has(option) && !paidFor.has(option));
          }),
        }
      : selected;
  const gift = settledOn?.welcomeGift ?? null;
  // The VAT inside a band recorded before its event kept it is taken at the rate the checkout's own lines
  // were charged at (the paid version's lines when the checkout kept none).
  const paidRates = settledOn
    ? Math.max(
        0,
        ...(settledOn.lines.length
          ? settledOn.lines.map((line) => line.vatRateBps)
          : (original?.lines.filter((line) => line.status !== 'declined').map((line) => line.vatRateBps) ??
            [])),
      )
    : 0;
  // The band is the settled checkout's own whatever version a later acceptance names. One the record cannot
  // prove is the paid version's own standing choice, never a later version's, and is flagged for Ben even
  // when that choice is nothing.
  const proven =
    settledOn && version ? await routeBandOf(scope, settledOn.quoteVersionId, settledOn.id, paidRates) : null;
  // A partner is paid no band, so a band the record cannot prove is never theirs to flag.
  const unproven =
    settledOn !== null &&
    version !== null &&
    version !== undefined &&
    proven === null &&
    input.share?.role !== 'partner';
  const band = unproven ? { bandPence: dateRoutePayPence(original?.pricing), vatPence: 0 } : proven;
  const pay = workOutSharePay(
    version,
    input.share ?? null,
    gift,
    paid !== null || input.versionAsAccepted === true,
    band,
  );
  if (!version || !pay) return null;
  return { version, pay, paid, band, unproven };
}

/** Whether the acceptance has a recorded result on this assignment: a pay change or a settled no-change. */
async function acceptanceAnswered(
  scope: BusinessScope,
  assignmentId: string,
  causeId: string,
): Promise<boolean> {
  const [found] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        inArray(events.type, ['pay.agreed', 'pay.acceptance_settled']),
        sql`${events.payload}->>'assignmentId' = ${assignmentId}`,
        sql`${events.payload}->>'causeId' = ${causeId}`,
      ),
    )
    .limit(1);
  return found !== undefined;
}

/** The result of an acceptance that wrote no row of its own, once per acceptance. */
async function recordAcceptanceSettled(
  scope: BusinessScope,
  input: {
    assignmentId: string;
    jobId: string;
    contractorPartyId: string;
    causeId: string;
    outcome: 'no_change' | 'recovered';
    changePence: number;
    by: Actor;
    at: Date;
  },
): Promise<void> {
  try {
    await appendEvent(scope, {
      type: 'pay.acceptance_settled',
      actor: input.by,
      subjectId: input.assignmentId,
      payload: {
        jobId: input.jobId,
        assignmentId: input.assignmentId,
        contractorPartyId: input.contractorPartyId,
        causeId: input.causeId,
        outcome: input.outcome,
        changePence: input.changePence,
      },
      idempotencyKey: `pay.acceptance_settled:${input.assignmentId}:${input.causeId}`,
      occurredAt: input.at,
      jobId: input.jobId,
      partyId: input.contractorPartyId,
    });
  } catch (error) {
    // A retry of the same acceptance: its result is already recorded.
    if (!(error instanceof DuplicateEventError)) throw error;
  }
}

export interface AgreedPayWritten {
  row: AgreedPayRow;
  /** What he is told: the new figure less the one he held before, or less the standing figure the caller read when he had no row yet (the whole figure when it has none). */
  changePence: number;
  /** False when his newest row already says these figures: nothing was written. */
  written: boolean;
}

/**
 * Write a lead's agreed pay. The one writer: `assignLead` calls it in its transaction, the customer's
 * acceptance of work calls it while a lead holds the job, and the backfill calls it for a lead who
 * held a job before the record existed or whose job an older build changed. It works from the
 * job's approved version, or from the version, gift and route band of the checkout that settled. Null
 * when the job has no approved version yet; his row is then written when one is. A repeat that works
 * out the same version, labour, route band, gift and floor as his newest row writes nothing; a changed figure
 * (checkout, an option, a gift) writes the next revision, so the history keeps each. A team day's
 * partner is written here too, on their own assignment, and each of the two agrees to their own share.
 */
export async function agreePay(
  scope: BusinessScope,
  input: {
    assignmentId: string;
    jobId: string;
    contractorPartyId: string;
    basis: AgreedPayBasis;
    by: Actor;
    at: Date;
    /** The version just approved, when the caller has it; otherwise the job's current one. */
    quoteVersionId?: string;
    /** `quoteVersionId` is a version the customer accepted and a later one may have replaced: he agrees to it, not to the one standing now. */
    versionAsAccepted?: boolean;
    /**
     * The checkout that settled: he agrees to what it was paid for, its version (which Ben may have
     * replaced since), its gift and the route band it charged, and not to the quote as it stands now.
     */
    checkoutId?: string;
    /** Agree exactly what `checkoutId` was paid for, whatever was accepted after it: a replay of that payment, not a placement. */
    exactCheckout?: boolean;
    /** Options bought later than the acceptance this write follows: it is agreed without them (catch-up of an older acceptance). */
    exceptOptions?: ReadonlySet<string>;
    /** Those of them sold on the accepted version itself: not exempted by an earlier version's payment for the name. */
    soldOnVersion?: ReadonlySet<string>;
    /** The acceptance this write follows (extra work's version, an option addition; a checkout's own id by default): his notice of it reads this write's change. */
    causeId?: string;
    /** What he held before the change when he has no row yet: the standing figure, so a first write is not counted as a raise from nothing. */
    baselinePence?: number;
    /** Grant this assignment the floor; left out, the newest row's floor stands, so a revision never withdraws a grant. */
    floorPence?: number;
  },
): Promise<AgreedPayWritten | null> {
  const [assignment] = await scope.tx
    .select({ role: assignments.role })
    .from(assignments)
    .where(and(eq(assignments.businessId, scope.businessId), eq(assignments.id, input.assignmentId)));
  const share = assignment ? await teamShareOf(scope, input.jobId, assignment.role) : null;
  const agreement = await workOutAgreement(scope, { ...input, share });
  if (!agreement) return null;
  const { version, pay, paid, unproven } = agreement;
  const causeId = input.causeId ?? paid?.id;
  // A band the record cannot prove was taken from the paid version's own standing choice: Ben checks it,
  // whether or not the figures change here (an agreement already at that band is no more proven for it).
  // An acceptance already answered was flagged then: a replay of it never raises the card again once Ben cleared it.
  if (unproven && !(causeId && (await acceptanceAnswered(scope, input.assignmentId, causeId))))
    await raiseAnomaly(scope, {
      jobId: input.jobId,
      check: 'agreed_band_unproven',
      expectedPence: 0,
      actualPence: pay.routeBandPence,
      by: input.by,
      at: input.at,
    });
  const before = await newestRow(scope, input.assignmentId);
  const floorPence = input.floorPence ?? before?.floorPence ?? 0;
  // The same version can work out differently once checkout or a payable extra changes it: only a row that
  // already says the same figures (and the same floor) is a repeat.
  if (
    before?.quoteVersionId === version.id &&
    before.labourPence === pay.labourPence &&
    before.routeBandPence === pay.routeBandPence &&
    before.giftPence === pay.giftPence &&
    before.floorPence === floorPence
  ) {
    // The acceptance changed no figure: say so on the record, so its notice is sent as that and not held, and
    // a replay of an unchanged checkout is answered and cannot raise the premium flag again after Ben cleared it.
    if (causeId)
      await recordAcceptanceSettled(scope, {
        assignmentId: input.assignmentId,
        jobId: input.jobId,
        contractorPartyId: input.contractorPartyId,
        causeId,
        outcome: 'no_change',
        changePence: 0,
        by: input.by,
        at: input.at,
      });
    return { row: before, changePence: 0, written: false };
  }
  const id = crypto.randomUUID();
  const [latest] = await scope.tx
    .select({ revision: max(agreedPay.revision) })
    .from(agreedPay)
    .where(and(eq(agreedPay.businessId, scope.businessId), eq(agreedPay.assignmentId, input.assignmentId)));
  await scope.tx.insert(agreedPay).values({
    id,
    businessId: scope.businessId,
    assignmentId: input.assignmentId,
    jobId: input.jobId,
    contractorPartyId: input.contractorPartyId,
    quoteVersionId: version.id,
    labourPence: pay.labourPence,
    routeBandPence: pay.routeBandPence,
    giftPence: pay.giftPence,
    floorPence,
    basis: input.basis,
    payRule: pay.payRule,
    payRuleVersion: pay.payRuleVersion,
    revision: (latest?.revision ?? 0) + 1,
    agreedAt: input.at,
  });
  const topUpPence = topUpOf(floorPence, pay);
  const changePence = totalOf(pay) + topUpPence - (before?.totalPence ?? input.baselinePence ?? 0);
  await appendEvent(scope, {
    type: 'pay.agreed',
    actor: input.by,
    subjectId: id,
    payload: {
      jobId: input.jobId,
      assignmentId: input.assignmentId,
      contractorPartyId: input.contractorPartyId,
      quoteVersionId: version.id,
      basis: input.basis,
      payRule: pay.payRule,
      labourPence: pay.labourPence,
      routeBandPence: pay.routeBandPence,
      giftPence: pay.giftPence,
      ...(floorPence > 0 ? { floorPence } : {}),
      changePence,
      ...(causeId ? { causeId } : {}),
    },
    idempotencyKey: `pay.agreed:${id}`,
    occurredAt: input.at,
    jobId: input.jobId,
    partyId: input.contractorPartyId,
  });
  const [row] = await scope.tx
    .select()
    .from(agreedPay)
    .where(and(eq(agreedPay.businessId, scope.businessId), eq(agreedPay.id, id)));
  return { row: rowOf(row!), changePence, written: true };
}

interface Revision {
  jobId: string;
  by: Actor;
  at: Date;
  quoteVersionId?: string;
  checkoutId?: string;
  causeId?: string;
  baselinePence?: number;
  firstOnly?: boolean;
}

/**
 * The customer accepted work (extra work, an option added after booking, a paid checkout) while a lead
 * holds the job: his pay is agreed again on it. Nothing happens when nobody holds the job or the
 * figures say nothing new. `firstOnly` is for what the desk or the system approves with no customer
 * acceptance (a draft, a held price, a first approval): it gives a lead with no row his first one and
 * leaves an agreement he already has exactly as it is. A team day's partner is agreed again on the same
 * acceptance, on their own lines; the answer is the lead's.
 */
export async function reviseAgreedPay(
  scope: BusinessScope,
  input: Revision,
): Promise<AgreedPayWritten | null> {
  const lead = await reviseLeadPay(scope, input);
  const [partner] = await scope.tx
    .select({ id: assignments.id, partyId: assignments.contractorPartyId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, input.jobId),
        eq(assignments.role, 'specialist'),
        isNull(assignments.releasedAt),
      ),
    );
  if (!partner) return lead;
  const held = await newestRow(scope, partner.id);
  // A partner's rows all come from this build: there is no older acceptance of theirs to catch up first.
  if (!(held && input.firstOnly))
    await agreePay(scope, {
      assignmentId: partner.id,
      jobId: input.jobId,
      contractorPartyId: partner.partyId,
      basis: held ? 'quote_revised' : 'assigned',
      by: input.by,
      at: input.at,
      ...(input.quoteVersionId ? { quoteVersionId: input.quoteVersionId } : {}),
      ...(input.checkoutId ? { checkoutId: input.checkoutId } : {}),
      ...(input.causeId ? { causeId: input.causeId } : {}),
    });
  return lead;
}

async function reviseLeadPay(scope: BusinessScope, input: Revision): Promise<AgreedPayWritten | null> {
  const [lead] = await scope.tx
    .select({ id: assignments.id, partyId: assignments.contractorPartyId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, input.jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  if (!lead) return null;
  const held = await newestRow(scope, lead.id);
  if (held && input.firstOnly) return null;
  // An acceptance an older build took before this one and wrote no row for is written first, so this
  // one's change is measured from it and never counts it again.
  // A lead with no row has his earlier proven changes recorded first: this write makes his first row, and
  // the acceptances before it would otherwise fall behind the cutoff that row sets.
  // A paid checkout names its own acceptance when the writer was given no cause: the same cutoff.
  const before = input.causeId ?? input.checkoutId;
  if (before) {
    await reconcileAgreedPay(scope, {
      jobId: input.jobId,
      by: input.by,
      at: input.at,
      before,
      ...(held ? {} : { recoverOnly: true }),
    });
  } else if (!held && input.firstOnly && (await acceptancesOf(scope, input.jobId, 0)).length) {
    // The desk or the system gives a lead his first row on a job the customer already paid work for, with
    // no acceptance of its own: what stands is what she last accepted, never a quote a desk edit changed
    // since, and the changes before it are recorded with it.
    return reconcileAgreedPay(scope, { jobId: input.jobId, by: input.by, at: input.at, onAccepted: true });
  }
  return agreePay(scope, {
    assignmentId: lead.id,
    jobId: input.jobId,
    contractorPartyId: lead.partyId,
    // The first row after placing him on a job quoted later is the one he takes the job at.
    basis: held ? 'quote_revised' : 'assigned',
    by: input.by,
    at: input.at,
    ...(input.quoteVersionId ? { quoteVersionId: input.quoteVersionId } : {}),
    ...(input.checkoutId ? { checkoutId: input.checkoutId } : {}),
    ...(input.causeId ? { causeId: input.causeId } : {}),
    ...(input.baselinePence !== undefined ? { baselinePence: input.baselinePence } : {}),
  });
}

/**
 * What the job's standing approved version works out to for a handyman now, or null: the baseline of
 * a lead who has no row yet, read before the change that is about to raise or lower it.
 */
export async function standingPayPence(scope: BusinessScope, jobId: string): Promise<number | null> {
  const version = (await loadCurrentQuoteVersions(scope, [jobId])).get(jobId);
  const gift = (await loadPaidCheckout(scope, jobId))?.welcomeGift ?? null;
  const pay = workOutSharePay(version, await teamShareOf(scope, jobId, 'lead'), gift);
  return pay ? totalOf(pay) : null;
}

/**
 * The one reader: each job's live lead's newest agreed pay row. A job nobody holds, or one whose lead
 * has no row, is absent. A released lead's rows are history and never read here. A handyman's own
 * screen passes his `partyId`: the row is his, or nothing, so a job that has since changed hands never
 * shows him the next lead's figure. With his `partyId` a team day's partner reads his own row, the
 * lead's never; without one the row is the lead's (`livePartnerPay` reads the partner's).
 */
export async function liveAgreedPay(
  scope: BusinessScope,
  jobIds: readonly string[],
  partyId?: string,
): Promise<Map<string, AgreedPayRow>> {
  const out = new Map<string, AgreedPayRow>();
  if (!jobIds.length) return out;
  const rows = await scope.tx
    .select({ row: agreedPay })
    .from(agreedPay)
    .innerJoin(
      assignments,
      and(eq(assignments.businessId, agreedPay.businessId), eq(assignments.id, agreedPay.assignmentId)),
    )
    .where(
      and(
        eq(agreedPay.businessId, scope.businessId),
        inArray(agreedPay.jobId, [...jobIds]),
        partyId ? inArray(assignments.role, ['lead', 'specialist']) : eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
        ...(partyId ? [eq(agreedPay.contractorPartyId, partyId)] : []),
      ),
    )
    .orderBy(asc(agreedPay.revision));
  for (const { row } of rows) out.set(row.jobId, rowOf(row));
  return out;
}

/** A team day's partner on the job, with his newest agreed pay row (null before one is written); null when no partner holds a part of it. */
export async function livePartnerPay(
  scope: BusinessScope,
  jobId: string,
): Promise<{ assignmentId: string; contractorPartyId: string; row: AgreedPayRow | null } | null> {
  const [partner] = await scope.tx
    .select({ id: assignments.id, partyId: assignments.contractorPartyId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.role, 'specialist'),
        isNull(assignments.releasedAt),
      ),
    );
  if (!partner) return null;
  return {
    assignmentId: partner.id,
    contractorPartyId: partner.partyId,
    row: await newestRow(scope, partner.id),
  };
}

/** A job's live agreed pay, or null. */
export async function liveAgreedPayOf(
  scope: BusinessScope,
  jobId: string,
  partyId?: string,
): Promise<AgreedPayRow | null> {
  return (await liveAgreedPay(scope, [jobId], partyId)).get(jobId) ?? null;
}

/**
 * A handyman who set off for or arrived at the job and then lost it, with the newest row he agreed to:
 * what Ben's sign-off shows and the ceiling of the part he may approve. Started means his own tap is on
 * the record (its key names the assignment, or, for an older tap, his own within the time he held it);
 * a handyman who gave the job back before any tap has nothing to be paid for. Anyone who holds the job again is its lead, not here.
 */
export async function leftJobRows(
  scope: BusinessScope,
  jobId: string,
  partyId?: string,
): Promise<AgreedPayRow[]> {
  const released = await scope.tx
    .select({
      id: assignments.id,
      partyId: assignments.contractorPartyId,
      assignedAt: assignments.assignedAt,
      releasedAt: assignments.releasedAt,
    })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.role, 'lead'),
        sql`${assignments.releasedAt} is not null`,
        ...(partyId ? [eq(assignments.contractorPartyId, partyId)] : []),
      ),
    )
    .orderBy(asc(assignments.releasedAt), asc(assignments.id));
  const [live] = await scope.tx
    .select({ partyId: assignments.contractorPartyId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  const out = new Map<string, AgreedPayRow>();
  for (const assignment of released) {
    if (assignment.partyId === live?.partyId) continue;
    const [tap] = await scope.tx
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.type, 'job.progress_reported'),
          or(
            eq(events.idempotencyKey, `progress:${jobId}:on_my_way:${assignment.id}`),
            eq(events.idempotencyKey, `progress:${jobId}:arrived:${assignment.id}`),
            // A tap recorded before its key named the assignment: his own, inside the time he held the job.
            and(
              inArray(events.idempotencyKey, [`progress:${jobId}:on_my_way`, `progress:${jobId}:arrived`]),
              eq(events.actor, partyActor(assignment.partyId)),
              gte(events.occurredAt, assignment.assignedAt),
              lte(events.occurredAt, assignment.releasedAt!),
            ),
          ),
        ),
      )
      .limit(1);
    if (!tap) continue;
    const [row] = await scope.tx
      .select()
      .from(agreedPay)
      .where(and(eq(agreedPay.businessId, scope.businessId), eq(agreedPay.assignmentId, assignment.id)))
      .orderBy(desc(agreedPay.revision))
      .limit(1);
    // A later release of the same handyman replaces his earlier one.
    if (row) out.set(assignment.partyId, rowOf(row));
  }
  return [...out.values()];
}

/**
 * Sign-off pays the live row. When the current version works out to a different figure, Ben is told
 * on his queue (`pay_differs_from_agreed`); the payout is still the row, and nothing is held back.
 */
export async function flagPayDifferingFromAgreed(
  scope: BusinessScope,
  input: { jobId: string; payoutId?: string; by: Actor; at: Date },
): Promise<boolean> {
  const row = await liveAgreedPayOf(scope, input.jobId);
  if (!row) return false;
  const version = (await loadCurrentQuoteVersions(scope, [input.jobId])).get(input.jobId);
  const gift = (await loadPaidCheckout(scope, input.jobId))?.welcomeGift ?? null;
  // The lead's row is the lead's share on a team day: it is measured against that share, not the whole job.
  const now = workOutSharePay(version, await teamShareOf(scope, input.jobId, 'lead'), gift);
  // Handy's top-up is not in what the version works out to: it is compared without it.
  if (!now || totalOf(now) === row.totalPence - row.topUpPence) return false;
  await raiseAnomaly(scope, {
    jobId: input.jobId,
    check: 'pay_differs_from_agreed',
    expectedPence: row.totalPence - row.topUpPence,
    actualPence: totalOf(now),
    ...(input.payoutId ? { payoutId: input.payoutId } : {}),
    by: input.by,
    at: input.at,
  });
  return true;
}

/** What the customer accepted on a job after an event, oldest first: a checkout paid, extra work accepted, options added after booking. */
async function acceptancesOf(scope: BusinessScope, jobId: string, afterSeq: number) {
  const checkoutIds = await scope.tx
    .select({ id: checkouts.id })
    .from(checkouts)
    .where(and(eq(checkouts.businessId, scope.businessId), eq(checkouts.jobId, jobId)));
  return scope.tx
    .select({ seq: events.seq, type: events.type, subjectId: events.subjectId, key: events.idempotencyKey })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        gt(events.seq, afterSeq),
        or(
          and(
            eq(events.jobId, jobId),
            or(
              // The customer accepting offered extra work; a desk approval is `quote.version_approved:`.
              and(
                eq(events.type, 'quote.version_approved'),
                like(events.idempotencyKey, 'quote.version_accepted:%'),
              ),
              // Options added after booking carry their option list in the key; one chosen as a checkout opens does not.
              and(
                eq(events.type, 'quote.service_options_chosen'),
                like(events.idempotencyKey, 'quote.service_options_chosen:%:%'),
              ),
            ),
          ),
          and(
            eq(events.type, 'checkout.paid'),
            inArray(
              events.subjectId,
              checkoutIds.length ? checkoutIds.map((checkout) => checkout.id) : [crypto.randomUUID()],
            ),
          ),
        ),
      ),
    )
    .orderBy(asc(events.seq));
}

/**
 * A live lead's row, brought up to what the customer accepted after his newest row was agreed and an
 * older build wrote no row for: a checkout paid, extra work accepted, or options added after booking.
 * Each such acceptance, oldest first, is agreed on the version or checkout it names (never the quote as
 * it stands now), under its own cause so the delayed notice of it can read the change. A desk
 * approval, an option chosen while a checkout opens, and a row nothing followed change nothing, and an
 * agreement that already says the figures is a repeat, so a valid agreement is never repriced.
 */
export async function reconcileAgreedPay(
  scope: BusinessScope,
  input: {
    jobId: string;
    by: Actor;
    at: Date;
    /** The cause of an acceptance being written live: only the acceptances before it are caught up. */
    before?: string;
    /** A lead with no row is not given one: only his earlier proven changes are recorded, because the live write that follows makes the first row. */
    recoverOnly?: boolean;
    /** A lead with no row is agreed on the newest acceptance of the job rather than on the quote as it stands. */
    onAccepted?: boolean;
  },
): Promise<AgreedPayWritten | null> {
  const [lead] = await scope.tx
    .select({ id: assignments.id, partyId: assignments.contractorPartyId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, input.jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  if (!lead) return null;
  const held = await newestRow(scope, lead.id);
  const base = {
    assignmentId: lead.id,
    jobId: input.jobId,
    contractorPartyId: lead.partyId,
    basis: 'backfilled' as const,
    by: input.by,
    at: input.at,
  };
  const causeOf = (event: { type: string; subjectId: string; key: string }) =>
    event.type === 'quote.service_options_chosen' ? uuidOfKey(event.key) : event.subjectId;
  type Accepted = Awaited<ReturnType<typeof acceptancesOf>>[number];
  // An acceptance is worked out with the options bought on its version up to it and none bought later: two
  // purchases on one version are each their own change.
  // Purchases anywhere on the job bound the replay: an option an acceptance copied without buying, bought
  // later on another version, is not part of it; one bought before it (on any version) still is.
  const inputOf = async (event: Accepted) => {
    if (event.type === 'checkout.paid')
      return { jobId: input.jobId, checkoutId: event.subjectId, exactCheckout: true };
    const later = await optionsBoughtAfter(scope, input.jobId, null, event.seq);
    for (const option of await optionsBoughtAfter(scope, input.jobId, null, 0, event.seq))
      later.delete(option);
    const soldOnVersion = await optionsBoughtAfter(scope, input.jobId, event.subjectId, event.seq);
    for (const option of soldOnVersion) later.add(option);
    return {
      jobId: input.jobId,
      quoteVersionId: event.subjectId,
      versionAsAccepted: true,
      exceptOptions: later,
      soldOnVersion,
    };
  };
  const share = await teamShareOf(scope, input.jobId, 'lead');
  const figureOf = async (event: Accepted) => {
    const worked = await workOutAgreement(scope, { ...(await inputOf(event)), share });
    return worked ? totalOf(worked.pay) : null;
  };
  const upToOf = (all: Accepted[]) => {
    const upTo = input.before ? all.findIndex((event) => causeOf(event) === input.before) : -1;
    return upTo < 0 ? all : all.slice(0, upTo);
  };
  // A lead with no row yet is agreed on today's figure. The changes the customer accepted while he held the
  // job are each told as their own change when the records prove what stood before them (the acceptance
  // before it, worked out the same way); the first acceptance of the job has no such predecessor and an
  // earlier row is never inserted: his current pay is not touched.
  const madeSeqOf = async () => {
    const [made] = await scope.tx
      .select({ seq: events.seq })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.type, 'assignment.made'),
          eq(events.subjectId, lead.id),
        ),
      );
    return made?.seq ?? null;
  };
  const recoverTenureChanges = async () => {
    const madeSeq = await madeSeqOf();
    if (madeSeq === null) return;
    const chain = upToOf(await acceptancesOf(scope, input.jobId, 0));
    for (const [i, event] of chain.entries()) {
      if (i === 0 || event.seq < madeSeq) continue;
      if (await acceptanceAnswered(scope, lead.id, causeOf(event))) continue;
      const own = await figureOf(event);
      const before = await figureOf(chain[i - 1]!);
      if (own === null || before === null) continue;
      await recordAcceptanceSettled(scope, {
        ...base,
        causeId: causeOf(event),
        outcome: 'recovered',
        changePence: own - before,
      });
    }
  };
  if (!held) {
    if (input.recoverOnly) {
      await recoverTenureChanges();
      return null;
    }
    const chain = input.onAccepted ? await acceptancesOf(scope, input.jobId, 0) : [];
    const newest = chain.at(-1);
    // An acceptance from before this assignment began belongs to an earlier tenure and is not told to him.
    // The first row answers the newest acceptance once, with its own change over the acceptance before it;
    // when that predecessor is not provable the row names no acceptance, and its notice is held, never read
    // as the whole figure.
    const previous = chain.length > 1 ? await figureOf(chain.at(-2)!) : null;
    const first = await agreePay(scope, {
      ...base,
      ...(newest ? await inputOf(newest) : {}),
      ...(newest &&
      newest.type !== 'checkout.paid' &&
      previous !== null &&
      newest.seq >= ((await madeSeqOf()) ?? 0)
        ? { causeId: causeOf(newest), baselinePence: previous }
        : {}),
    });
    if (first) await recoverTenureChanges();
    return first;
  }
  // Acceptances are counted from his first row: a later row written by a newer build for a different
  // acceptance must not hide one an older build accepted before it.
  const [firstRow] = await scope.tx
    .select()
    .from(agreedPay)
    .where(and(eq(agreedPay.businessId, scope.businessId), eq(agreedPay.assignmentId, lead.id)))
    .orderBy(asc(agreedPay.revision))
    .limit(1);
  const [recorded] = await scope.tx
    .select({ seq: events.seq })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'pay.agreed'),
        eq(events.subjectId, firstRow!.id),
      ),
    );
  const acceptedAll = await acceptancesOf(scope, input.jobId, recorded?.seq ?? 0);
  // The newest acceptance is what his pay must end up as. When a row already answers it (a newer
  // build's writer, or an earlier pass), the older ones are superseded and nothing is repriced.
  // Options bought after booking all name the version, so each purchase is its own cause, the one the live
  // write and the notice name (`optionPurchaseCause`, from the same record key): one purchase answered never
  // marks another on the same version answered. Older notices that name a random id are not matched.
  const accepted = upToOf(acceptedAll);
  const answered = new Set(
    (
      await scope.tx
        .select({ cause: sql<string>`${events.payload}->>'causeId'` })
        .from(events)
        .where(
          and(
            eq(events.businessId, scope.businessId),
            inArray(events.type, ['pay.agreed', 'pay.acceptance_settled']),
            eq(events.jobId, input.jobId),
            sql`${events.payload}->>'assignmentId' = ${lead.id}`,
          ),
        )
    ).map((row) => row.cause),
  );
  // Only what follows the newest acceptance a row answers is written: an older one is never appended after a newer row.
  const lastAnswered = accepted.findLastIndex((event) => answered.has(causeOf(event)));
  const pending = accepted.slice(lastAnswered + 1);
  // An acceptance an older build took before a row that already stands keeps its own change: worked out from
  // its own version less what stood before it, and recorded beside the rows, never as a row ahead of them.
  // What the record cannot prove (a version several add-ons changed) is left unrecorded.
  for (const [i, event] of accepted.slice(0, Math.max(lastAnswered, 0)).entries()) {
    if (answered.has(causeOf(event))) continue;
    const own = await figureOf(event);
    const before = i === 0 ? rowOf(firstRow!).totalPence : await figureOf(accepted[i - 1]!);
    if (own === null || before === null) continue;
    await recordAcceptanceSettled(scope, {
      ...base,
      causeId: causeOf(event),
      outcome: 'recovered',
      changePence: own - before,
    });
  }
  let last: AgreedPayWritten | null = null;
  for (const event of pending) {
    const written = await agreePay(scope, {
      ...base,
      ...(await inputOf(event)),
      ...(event.type === 'checkout.paid' ? {} : { causeId: causeOf(event) }),
    });
    if (written?.written) last = written;
  }
  return last;
}

/**
 * Once per business: a `backfilled` row for each live lead on a job with an approved version who has
 * none, and a new row for one an older build left behind a change it accepted (`reconcileAgreedPay`).
 * A second run writes nothing that the first already says.
 */
export async function backfillAgreedPay(scope: BusinessScope, at: Date): Promise<{ written: number }> {
  const leads = await scope.tx
    .select({ id: assignments.id, jobId: assignments.jobId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    )
    .orderBy(asc(assignments.assignedAt), asc(assignments.id));
  let written = 0;
  for (const lead of leads) {
    // The job's row is held while its lead is read again: a release, a new lead or a revision that
    // landed since the list was read is seen.
    await scope.tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, lead.jobId)))
      .for('no key update');
    const result = await reconcileAgreedPay(scope, {
      jobId: lead.jobId,
      by: systemActor('agreed_pay_backfill'),
      at,
    });
    if (result?.written) written += 1;
  }
  return { written };
}
