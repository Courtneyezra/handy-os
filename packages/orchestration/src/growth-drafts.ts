/**
 * The growth drafts' record (HAO-1300): the pages and offers the Handy agent drafts, waiting for the
 * founder's yes. This file saves, lists, answers and lapses them; it drafts nothing. An approved
 * offer draft goes into the Offers record through the Offers page's own save, which the caller passes in;
 * an approved page draft is published as a page record (`page-records.ts`) in the approval's own transaction.
 *
 * Every save and every edit passes the content checks of `checkGrowthDraft` (@handy-os/contracts)
 * against the business's own service area and trades. At most three drafts wait at once, and one
 * nobody answers for fourteen days lapses. Each verdict goes on the decision record with skill
 * growth: the event carries ids and state, the founder's words sit in the erasable
 * `decision_rationales` row the event names.
 */
import { randomUUID } from 'node:crypto';
import {
  checkGrowthDraft,
  fillOfferWords,
  DecisionRationale,
  holdsTrade,
  GROWTH_DRAFT_LAPSE_DAYS,
  GrowthDraftInput,
  GrowthReason,
  DEFAULT_OFFERS,
  OFFER_WORD_FIELDS,
  offerGiftRevision,
  roleGrants,
  OfferDraftFields,
  FOUNDER_SAVED_REASON,
  type OfferWordField,
  OffersSetting,
  MAX_WAITING_GROWTH_DRAFTS,
  MAX_WAITING_REVIEW_REPLIES,
  PageDraftFields,
  type ReviewReplyFields,
  systemActor,
  type Actor,
  type GrowthCoverage,
  type GrowthDraftState,
  type GrowthDraftView,
  type GrowthProblem,
  type GrowthRefusal,
  type OfferGift,
} from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { loadWelcomeGiftConfig, lockOffers } from '@handy-os/quoting';
import { addDays, ukInstant, vettedHandymen } from '@handy-os/scheduling';
import { and, asc, eq, inArray, lte, ne, sql } from 'drizzle-orm';
import { readServiceAreas } from '@handy-os/desk';
import { publishApprovedPage } from './page-records';
import { GOOGLE_REVIEWS_ACTOR, moveReview, reviewViewsOf, reviewWordsOf } from './google-review-store';

const { growthDrafts, decisionRationales, jobs, settingVersions, roleAssignments } = schema;

export class GrowthDraftRefusedError extends Error {
  constructor(
    readonly refusal: GrowthRefusal,
    readonly problems: readonly GrowthProblem[] = [],
  ) {
    super(
      problems.length
        ? `growth draft refused (${refusal}): ${problems.map((p) => p.message).join('; ')}`
        : `growth draft refused (${refusal})`,
    );
    this.name = 'GrowthDraftRefusedError';
  }
}

const DAY_MS = 86_400_000;
/** How many ids one query binds; the database allows far fewer than a large figure can list. */
export const BIND_BATCH = 1000;

/**
 * What the business covers now: its service area as it set it, and the trades somebody cleared to
 * take work today holds, the same read the welcome gift makes.
 */
export async function growthCoverage(scope: BusinessScope, now: Date): Promise<GrowthCoverage> {
  const areas = await readServiceAreas(scope);
  const held = (await vettedHandymen(scope, now)).map((handyman) => handyman.skills);
  return { areas, coversTrade: (trade) => held.some((skills) => holdsTrade(skills, trade)) };
}

/** One lock per business so two saves cannot both take the last of the three places. */
/** The one lock every growth write takes, so a switch change, a save and a verdict wait for each other. */
export const lockGrowth = (scope: BusinessScope) =>
  scope.tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`growth_drafts:${scope.businessId}`}))`);

const LAPSER = systemActor('clock');

/**
 * The gift terms an offer draft takes, copied by code and never written by the agent: the gift of
 * the offer the founder last approved, or the welcome gift's rules when none was. A founder's yes is a
 * version of the Offers record written by someone who held `growth.approve` at that moment (its reason
 * carries `FOUNDER_SAVED_REASON`, or, for a version older than the marker, the role grants' history says so), that added an offer or changed its gift against the list before it
 * (the default calendar for the first version). A later edit by Ben, a later role change, and End now
 * are never a founder's yes.
 */
export async function growthOfferGift(scope: BusinessScope): Promise<OfferGift> {
  const versions = await scope.tx
    .select({
      value: settingVersions.value,
      reason: settingVersions.reason,
      changedBy: settingVersions.changedBy,
      changedAt: settingVersions.changedAt,
    })
    .from(settingVersions)
    .where(and(eq(settingVersions.businessId, scope.businessId), eq(settingVersions.key, 'marketing.offers')))
    .orderBy(asc(settingVersions.version));
  const grants = await scope.tx
    .select({
      partyId: roleAssignments.partyId,
      role: roleAssignments.role,
      grantedAt: roleAssignments.grantedAt,
      revokedAt: roleAssignments.revokedAt,
    })
    .from(roleAssignments)
    .where(eq(roleAssignments.businessId, scope.businessId));
  // A version saved before the marker existed has no suffix: it counts when its writer held a role
  // that grants the approval at the moment of the write, by the grants' own history.
  const wasFounder = (version: { reason: string | null; changedBy: string; changedAt: Date }) =>
    version.reason?.endsWith(FOUNDER_SAVED_REASON) ||
    grants.some(
      (grant) =>
        version.changedBy === `party:${grant.partyId}` &&
        roleGrants(grant.role, 'growth.approve') &&
        grant.grantedAt <= version.changedAt &&
        (!grant.revokedAt || grant.revokedAt > version.changedAt),
    );
  const giftsOf = (offers: readonly { key: string; gift: OfferGift }[]) =>
    new Map(offers.map((offer) => [offer.key, JSON.stringify(offer.gift)]));
  let before = giftsOf(DEFAULT_OFFERS.offers);
  let approved: OfferGift | null = null;
  for (const version of versions) {
    const parsed = OffersSetting.safeParse(version.value);
    if (!parsed.success) continue;
    const now = giftsOf(parsed.data.offers);
    if (wasFounder(version))
      for (const offer of parsed.data.offers)
        if (before.get(offer.key) !== now.get(offer.key)) approved = offer.gift;
    before = now;
  }
  if (approved) return approved;
  const welcome = await loadWelcomeGiftConfig(scope);
  return {
    minQuotePence: welcome.minQuotePence,
    firstTimeOnly: welcome.firstTimeOnly,
    excludeQuotedCategories: welcome.excludeQuotedCategories,
    maxMinutes: welcome.maxMinutes,
    handymanPayBps: welcome.handymanPayBps,
  };
}

/** A reply nobody approved is turned down, so its review's name and words start their retention period. */
async function declineReplyReview(scope: BusinessScope, draftId: string, now: Date) {
  const [draft] = await scope.tx
    .select({ kind: growthDrafts.kind, fields: growthDrafts.fields })
    .from(growthDrafts)
    .where(and(eq(growthDrafts.businessId, scope.businessId), eq(growthDrafts.id, draftId)));
  if (draft?.kind === 'review_reply')
    await moveReview(
      scope,
      (draft.fields as ReviewReplyFields).reviewId,
      'declined',
      GOOGLE_REVIEWS_ACTOR,
      now,
    );
}

/**
 * Retires a reply whose review Google shows answered: a waiting, approved or changed draft becomes lapsed, so
 * nothing is left for the founder to approve or for a later step to post. Returns whether one was retired.
 */
export async function retireReplyDraft(scope: BusinessScope, draftId: string, now: Date): Promise<boolean> {
  const moved = await scope.tx
    .update(growthDrafts)
    .set({ state: 'lapsed', decidedAt: now, decidedBy: LAPSER, previewEdit: null })
    .where(
      and(
        eq(growthDrafts.businessId, scope.businessId),
        eq(growthDrafts.id, draftId),
        eq(growthDrafts.kind, 'review_reply'),
        inArray(growthDrafts.state, ['waiting', 'approved', 'changed']),
      ),
    )
    .returning({ id: growthDrafts.id });
  if (!moved.length) return false;
  await appendEvent(scope, {
    type: 'growth_draft.lapsed',
    actor: LAPSER,
    subjectId: draftId,
    payload: {},
    idempotencyKey: `growth_draft.lapsed:${draftId}`,
    occurredAt: now,
  });
  return true;
}

/**
 * The content checks' view of what a draft may speak of: the business's coverage, and for a reply the
 * words of the review it answers.
 */
async function coverageFor(
  scope: BusinessScope,
  now: Date,
  draft: GrowthDraftInput,
): Promise<GrowthCoverage> {
  const coverage = await growthCoverage(scope, now);
  return draft.kind === 'review_reply'
    ? { ...coverage, reviewWords: await reviewWordsOf(scope, draft.fields.reviewId) }
    : coverage;
}

/**
 * The one lapse transition: it writes only while the draft is still waiting and due, and records the
 * event only when it did. A save, a verdict, the sweep and the queue's clock can overlap on one draft;
 * the loser finds nothing to update and does nothing, so no overlap fails an unrelated request.
 */
async function lapseOne(scope: BusinessScope, id: string, now: Date): Promise<boolean> {
  const moved = await scope.tx
    .update(growthDrafts)
    .set({ state: 'lapsed', decidedAt: now, decidedBy: LAPSER, previewEdit: null })
    .where(
      and(
        eq(growthDrafts.businessId, scope.businessId),
        eq(growthDrafts.id, id),
        eq(growthDrafts.state, 'waiting'),
        lte(growthDrafts.lapsesAt, now),
      ),
    )
    .returning({ id: growthDrafts.id });
  if (!moved.length) return false;
  await declineReplyReview(scope, id, now);
  await appendEvent(scope, {
    type: 'growth_draft.lapsed',
    actor: LAPSER,
    subjectId: id,
    payload: {},
    idempotencyKey: `growth_draft.lapsed:${id}`,
    occurredAt: now,
  });
  return true;
}

/**
 * Delete the kept words of every preview link that has expired, whatever the draft's state; with `only`, of
 * that draft alone. A copy a newer preview link replaced has a later expiry and stays.
 */
async function clearExpiredPreviews(scope: BusinessScope, now: Date, only?: string): Promise<void> {
  const cleared = await scope.tx
    .update(growthDrafts)
    .set({ previewEdit: null })
    .where(
      and(
        eq(growthDrafts.businessId, scope.businessId),
        ...(only ? [eq(growthDrafts.id, only)] : []),
        sql`${growthDrafts.previewEdit} is not null and (${growthDrafts.previewEdit}->>'expiresAt')::timestamptz <= ${now.toISOString()}::timestamptz`,
      ),
    )
    .returning({ id: growthDrafts.id });
  for (const { id } of cleared)
    await appendEvent(scope, {
      type: 'growth_draft.preview_cleared',
      actor: LAPSER,
      subjectId: id,
      payload: {},
      idempotencyKey: `growth_draft.preview_cleared:${id}:${now.getTime()}`,
      occurredAt: now,
    });
}

/** The queue's clock at a preview link's expiry: the unsaved words kept for it go, the saved draft stays. */
export async function clearGrowthPreview(scope: BusinessScope, draftId: string, now: Date): Promise<void> {
  await clearExpiredPreviews(scope, now, draftId);
}

/** Close every waiting draft whose fourteen days are up. Returns how many lapsed. */
export async function lapseGrowthDrafts(scope: BusinessScope, now: Date): Promise<number> {
  await clearExpiredPreviews(scope, now);
  const due = await scope.tx
    .select({ id: growthDrafts.id })
    .from(growthDrafts)
    .where(
      and(
        eq(growthDrafts.businessId, scope.businessId),
        eq(growthDrafts.state, 'waiting'),
        lte(growthDrafts.lapsesAt, now),
      ),
    );
  return lapseListedGrowthDrafts(
    scope,
    due.map((row) => row.id),
    now,
  );
}

/**
 * Lapse the listed drafts that are still waiting and due. The list may be stale by the time it is
 * used (the queue's clock can have lapsed one meanwhile): such a draft is skipped, not failed.
 */
export async function lapseListedGrowthDrafts(
  scope: BusinessScope,
  ids: readonly string[],
  now: Date,
): Promise<number> {
  let lapsed = 0;
  for (const id of ids) if (await lapseOne(scope, id, now)) lapsed += 1;
  return lapsed;
}

/**
 * The queue's clock for one draft, run at its deadline with no other write needed: it lapses the
 * draft if it is still waiting and due. A draft already answered, or not yet due, is left alone.
 */
export async function lapseGrowthDraft(
  scope: BusinessScope,
  id: string,
  now: Date,
): Promise<'lapsed' | 'unchanged'> {
  return (await lapseOne(scope, id, now)) ? 'lapsed' : 'unchanged';
}

export interface NewGrowthDraft {
  draft: GrowthDraftInput;
  reason: GrowthReason;
  /** Who drafted it: the Handy agent, `agent:handy`. */
  by: Actor;
  now: Date;
  /** The same draft handed over twice is saved once. */
  idempotencyKey: string;
  /** What the words may speak of, when narrower than the business's own coverage (an offer: where there is room). */
  coverage?: GrowthCoverage;
}

const sameWords = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * The founder's no stands whatever the draft is called: an offer with a rejected offer's name, or with its page and
 * WhatsApp words, or a page for a rejected page's trade and place, is refused here at save time.
 */
async function refuseRepeatOfRejected(scope: BusinessScope, draft: GrowthDraftInput) {
  if (draft.kind === 'review_reply') return;
  const rejected = await scope.tx
    .select({ fields: growthDrafts.fields })
    .from(growthDrafts)
    .where(
      and(
        eq(growthDrafts.businessId, scope.businessId),
        eq(growthDrafts.kind, draft.kind),
        eq(growthDrafts.state, 'rejected'),
      ),
    );
  const repeats = rejected.some((row) => {
    if (draft.kind === 'offer') {
      const old = row.fields as OfferDraftFields;
      return (
        sameWords(old.name) === sameWords(draft.fields.name) ||
        (sameWords(old.pageWords) === sameWords(draft.fields.pageWords) &&
          sameWords(old.whatsappWords) === sameWords(draft.fields.whatsappWords))
      );
    }
    const old = row.fields as PageDraftFields;
    return (
      sameWords(old.trade) === sameWords(draft.fields.trade) &&
      sameWords(old.city) === sameWords(draft.fields.city) &&
      sameWords(old.suburb ?? '') === sameWords(draft.fields.suburb ?? '')
    );
  });
  if (repeats)
    throw new GrowthDraftRefusedError('content', [
      { check: 'repeats_rejected', message: 'the founder already turned this draft down' },
    ]);
}

/** Put a draft up for the founder's yes, after the content checks and the limit of three waiting. */
export async function saveGrowthDraft(scope: BusinessScope, input: NewGrowthDraft): Promise<{ id: string }> {
  await lockGrowth(scope);
  await lapseGrowthDrafts(scope, input.now);
  const reason = GrowthReason.parse(input.reason);
  const problems = checkGrowthDraft(
    input.draft,
    input.coverage ?? (await coverageFor(scope, input.now, input.draft)),
  );
  if (problems.length) throw new GrowthDraftRefusedError('content', problems);
  const draft = GrowthDraftInput.parse(input.draft);
  await refuseRepeatOfRejected(scope, draft);
  const backing = [...new Set(reason.figures.flatMap((figure) => figure.jobIds))];
  // In batches: a figure may list every job it counts, and one query holds only so many bind values.
  let found = 0;
  for (let i = 0; i < backing.length; i += BIND_BATCH) {
    const rows = await scope.tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.id, backing.slice(i, i + BIND_BATCH))));
    found += rows.length;
  }
  if (found !== backing.length)
    throw new GrowthDraftRefusedError('content', [
      { check: 'shape', message: 'a figure names a job that is not this business’s' },
    ]);
  // Replies to reviews wait beside the weekly page and offer, never in their three places.
  const waitingReplies = await countWaitingGrowthDrafts(scope, input.now, 'review_reply');
  if (
    draft.kind === 'review_reply'
      ? waitingReplies >= MAX_WAITING_REVIEW_REPLIES
      : (await countWaitingGrowthDrafts(scope, input.now)) >= MAX_WAITING_GROWTH_DRAFTS
  )
    throw new GrowthDraftRefusedError('too_many_waiting');
  const id = randomUUID();
  let lapsesAt = new Date(input.now.getTime() + GROWTH_DRAFT_LAPSE_DAYS * DAY_MS);
  if (draft.kind === 'offer') {
    // An offer cannot start in the past, so a draft nobody answers by the end of its first day lapses.
    const startPassed = ukInstant(addDays(draft.fields.startDay, 1), '00:00');
    if (startPassed.getTime() <= input.now.getTime())
      throw new GrowthDraftRefusedError('content', [
        { check: 'dates', message: 'the offer starts on a day that has already gone' },
      ]);
    if (startPassed < lapsesAt) lapsesAt = startPassed;
  }
  await appendEvent(scope, {
    type: 'growth_draft.saved',
    actor: input.by,
    subjectId: id,
    payload: { kind: draft.kind },
    idempotencyKey: `growth_draft.saved:${input.idempotencyKey}`,
    occurredAt: input.now,
  });
  await scope.tx.insert(growthDrafts).values({
    id,
    businessId: scope.businessId,
    kind: draft.kind,
    fields: draft.fields,
    reason,
    createdAt: input.now,
    lapsesAt,
  });
  await enqueueJob(
    scope,
    {
      type: 'growth.draft_lapse',
      payload: { draftId: id },
      dedupeKey: `growth.draft_lapse:${id}`,
      runAt: lapsesAt,
    },
    input.now,
  );
  return { id };
}

export async function countWaitingGrowthDrafts(
  scope: BusinessScope,
  now: Date,
  of: 'weekly' | 'review_reply' = 'weekly',
): Promise<number> {
  const [row] = await scope.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(growthDrafts)
    .where(
      and(
        eq(growthDrafts.businessId, scope.businessId),
        of === 'weekly' ? ne(growthDrafts.kind, 'review_reply') : eq(growthDrafts.kind, 'review_reply'),
        eq(growthDrafts.state, 'waiting'),
        sql`${growthDrafts.lapsesAt} > ${now}`,
      ),
    );
  return row?.n ?? 0;
}

/** The drafts waiting now, oldest first; a draft past its lapse is not waiting. */
export async function readWaitingGrowthDrafts(scope: BusinessScope, now: Date): Promise<GrowthDraftView[]> {
  const rows = await scope.tx
    .select()
    .from(growthDrafts)
    .where(
      and(
        eq(growthDrafts.businessId, scope.businessId),
        eq(growthDrafts.state, 'waiting'),
        sql`${growthDrafts.lapsesAt} > ${now}`,
      ),
    )
    .orderBy(asc(growthDrafts.createdAt));
  const gift = rows.some((row) => row.kind === 'offer') ? await growthOfferGift(scope) : null;
  const reviews = await reviewViewsOf(
    scope,
    rows.flatMap((row) => (row.kind === 'review_reply' ? [(row.fields as ReviewReplyFields).reviewId] : [])),
  );
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    state: row.state,
    // An offer's snow rides beside its fields, never inside them (see `OfferDraftViewFields`).
    ...(row.kind === 'offer'
      ? (({ snow, ...rest }) => ({ fields: rest as GrowthDraftView['fields'], snow: snow === true }))(
          row.fields as { snow?: boolean },
        )
      : { fields: row.fields as GrowthDraftView['fields'], snow: false }),
    reason: row.reason as GrowthDraftView['reason'],
    createdAt: row.createdAt.toISOString(),
    lapsesAt: row.lapsesAt.toISOString(),
    edited: row.originalFields !== null,
    gift: row.kind === 'offer' ? gift : null,
    review:
      row.kind === 'review_reply' ? (reviews.get((row.fields as ReviewReplyFields).reviewId) ?? null) : null,
  }));
}

type Verdict = Extract<GrowthDraftState, 'approved' | 'changed' | 'rejected'>;

/**
 * Puts an approved offer into the Offers record, with the gift code copied for it. It is the Offers
 * page's own save (the API passes it), so its refusals (overlap, a start in the past, too many offers)
 * hold: it throws, and the verdict is not recorded.
 */
export type PublishOffer = (
  offer: OfferDraftFields & { gift: OfferGift; minimumIn: OfferWordField[] },
) => Promise<void>;

export interface GrowthApproval {
  publishOffer: PublishOffer;
  /** `offerGiftRevision` of the gift the founder was shown; an offer is approved only while it is still the gift copied. */
  giftRevision?: string;
}

/**
 * The words a preview may show for a waiting page draft: the founder's unsaved edit, held to the checks a
 * saved edit meets, or the stored draft when there is none. Null when no such draft waits.
 */
export async function pageDraftForPreview(
  scope: BusinessScope,
  id: string,
  now: Date,
  edit?: GrowthDraftInput,
): Promise<PageDraftFields | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  const [row] = await scope.tx
    .select({ kind: growthDrafts.kind, state: growthDrafts.state, fields: growthDrafts.fields })
    .from(growthDrafts)
    .where(and(eq(growthDrafts.businessId, scope.businessId), eq(growthDrafts.id, id)));
  if (!row || row.kind !== 'page' || row.state !== 'waiting') return null;
  if (!edit) return PageDraftFields.parse(row.fields);
  if (edit.kind !== 'page')
    throw new GrowthDraftRefusedError('content', [
      { check: 'shape', message: 'a draft keeps its kind when changed' },
    ]);
  const problems = checkGrowthDraft(edit, await growthCoverage(scope, now));
  if (problems.length) throw new GrowthDraftRefusedError('content', problems);
  return edit.fields;
}

async function decide(
  scope: BusinessScope,
  id: string,
  by: Actor,
  now: Date,
  verdict: Verdict,
  words: string,
  edit?: GrowthDraftInput,
  approval?: GrowthApproval,
): Promise<void> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
    throw new GrowthDraftRefusedError('not_found');
  await lockGrowth(scope);
  await lapseGrowthDrafts(scope, now);
  const [row] = await scope.tx
    .select()
    .from(growthDrafts)
    .where(and(eq(growthDrafts.businessId, scope.businessId), eq(growthDrafts.id, id)))
    .for('update');
  if (!row) throw new GrowthDraftRefusedError('not_found');
  if (row.state !== 'waiting') throw new GrowthDraftRefusedError('not_waiting');
  const rationale = DecisionRationale.parse(words);
  if (edit) {
    if (edit.kind !== row.kind)
      throw new GrowthDraftRefusedError('content', [
        { check: 'shape', message: 'a draft keeps its kind when changed' },
      ]);
    // A reply stays the answer to the review it was drafted for, whatever an edit names.
    if (edit.kind === 'review_reply' && edit.fields.reviewId !== (row.fields as ReviewReplyFields).reviewId)
      throw new GrowthDraftRefusedError('content', [
        { check: 'shape', message: 'a reply stays the answer to its own review when changed' },
      ]);
    const problems = checkGrowthDraft(edit, await coverageFor(scope, now, edit));
    if (problems.length) throw new GrowthDraftRefusedError('content', problems);
  } else if (verdict === 'approved' && (row.kind === 'page' || row.kind === 'review_reply')) {
    // A page goes live on approval, and a reply goes to Google, so what was drafted is checked again
    // against today's coverage and the thin-content bar, which can have moved since the draft was saved.
    const stored = { kind: row.kind, fields: row.fields } as GrowthDraftInput;
    const problems = checkGrowthDraft(stored, await coverageFor(scope, now, stored));
    if (problems.length) throw new GrowthDraftRefusedError('content', problems);
  }
  if (verdict !== 'rejected' && row.kind === 'offer') {
    // The words a customer will read are checked again as stored, so a draft saved before a check
    // existed cannot reach the Offers record with a placeholder the code does not fill.
    if (!edit) {
      const problems = checkGrowthDraft(
        { kind: 'offer', fields: row.fields },
        await growthCoverage(scope, now),
      );
      if (problems.length) throw new GrowthDraftRefusedError('content', problems);
    }
    await lockOffers(scope);
    if (!approval)
      throw new GrowthDraftRefusedError('content', [
        { check: 'shape', message: 'an offer draft is approved into the Offers record' },
      ]);
    const fields = OfferDraftFields.parse(edit?.fields ?? row.fields);
    const gift = await growthOfferGift(scope);
    if (approval.giftRevision !== offerGiftRevision(gift))
      throw new GrowthDraftRefusedError('gift_changed', [
        { check: 'shape', message: 'the gift terms changed since you read them: read them again' },
      ]);
    await approval.publishOffer({
      ...fields,
      name: fillOfferWords(fields.name, gift),
      pageWords: fillOfferWords(fields.pageWords, gift),
      whatsappWords: fillOfferWords(fields.whatsappWords, gift),
      gift,
      minimumIn: OFFER_WORD_FIELDS.filter((field) => fields[field].includes('{minimum}')),
    });
  }
  const decisionId = randomUUID();
  await appendEvent(scope, {
    type: 'growth_draft.decided',
    actor: by,
    subjectId: id,
    payload: { decisionId, skill: 'growth', state: verdict },
    idempotencyKey: `growth_draft.decided:${id}`,
    occurredAt: now,
  });
  await scope.tx
    .update(growthDrafts)
    .set({
      state: verdict,
      decidedBy: by,
      decidedAt: now,
      // The unsaved words a preview kept leave with the question they were for.
      previewEdit: null,
      ...(edit ? { fields: edit.fields, originalFields: row.fields } : {}),
    })
    .where(and(eq(growthDrafts.businessId, scope.businessId), eq(growthDrafts.id, id)));
  if (row.kind === 'review_reply')
    await moveReview(
      scope,
      (row.fields as ReviewReplyFields).reviewId,
      verdict === 'rejected' ? 'declined' : 'approved',
      by,
      now,
    );
  if (verdict !== 'rejected' && row.kind === 'page')
    await publishApprovedPage(scope, id, PageDraftFields.parse(edit ? edit.fields : row.fields), by, now);
  await appendEvent(scope, {
    type: 'agent.rationale_recorded',
    actor: by,
    subjectId: decisionId,
    payload: { growthDraftId: id },
    idempotencyKey: `agent.rationale_recorded:${decisionId}`,
    occurredAt: now,
  });
  await scope.tx
    .insert(decisionRationales)
    .values({ id: decisionId, businessId: scope.businessId, growthDraftId: id, rationale });
}

/** The founder's yes. The caller has checked `growth.approve`. */
export const approveGrowthDraft = (
  scope: BusinessScope,
  id: string,
  by: Actor,
  now: Date,
  approval?: GrowthApproval,
) => decide(scope, id, by, now, 'approved', 'Approved as the agent drafted it.', undefined, approval);

/** The founder edited the words, then approved: checked like any save, recorded as edited. */
export const changeGrowthDraft = (
  scope: BusinessScope,
  id: string,
  edit: GrowthDraftInput,
  by: Actor,
  now: Date,
  approval?: GrowthApproval,
) => decide(scope, id, by, now, 'changed', 'Approved after the founder changed it.', edit, approval);

/** The founder's no, with the reason they gave. */
export const rejectGrowthDraft = (scope: BusinessScope, id: string, reason: string, by: Actor, now: Date) =>
  decide(scope, id, by, now, 'rejected', reason);
