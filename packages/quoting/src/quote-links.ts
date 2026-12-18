/**
 * The customer's way in to a quote: its link, and the price lock that starts when they first open it.
 *
 * A link is one per quote and lasts as long as the quote does; the page behind it shows whichever
 * version stands. Its token is the whole credential: nobody signs in to read a quote. It carries the
 * business it belongs to, so a request can be put in that business's scope before anything is read,
 * and a random part that cannot be guessed.
 *
 * The price lock is per version and runs from the first open (answer 142): an unopened version has
 * no lock and does not lapse. Nothing here writes a price; the one price writer is price-writer.ts.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { isUuid, type Actor, type JobStage } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { priceLockExpiry, priceLockState, type PriceLockState } from '@handy-os/domain';
import {
  hasPendingQuoteInput,
  isRepairJob,
  linkIsFor,
  linkNeedsReview,
  openRepair,
  repairIntakeStartedAt,
  quoteHeldForPerson,
  repairRecordOf,
} from '@handy-os/desk';
import { and, desc, eq } from 'drizzle-orm';
import { awaitsRelease } from './review';

const { jobs, quoteLinks, quotePriceLocks, quotes } = schema;

/** The bytes of the random part of a token: 96 bits. */
const SECRET_BYTES = 12;
const BUSINESS_CHARS = 22;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{38}$/;

/** A new token for a quote of this business. */
export function newQuoteLinkToken(businessId: string): string {
  if (!isUuid(businessId))
    throw new TypeError('a quote link belongs to a business: businessId must be a uuid');
  const business = Buffer.from(businessId.replaceAll('-', ''), 'hex').toString('base64url');
  return business + randomBytes(SECRET_BYTES).toString('base64url');
}

/** The business a token says it belongs to, or null when it is not a token at all. Proves nothing by itself. */
export function businessOfQuoteLinkToken(token: unknown): string | null {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null;
  const hex = Buffer.from(token.slice(0, BUSINESS_CHARS), 'base64url').toString('hex');
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return isUuid(id) ? id : null;
}

export class QuoteNotFoundError extends Error {
  constructor(readonly quoteId: string) {
    super(`this business has no quote ${quoteId}`);
    this.name = 'QuoteNotFoundError';
  }
}

export interface QuoteLink {
  linkId: string;
  quoteId: string;
  jobId: string;
  token: string;
}

async function classifyLink(
  scope: BusinessScope,
  link: { id: string; jobId: string },
  repair: boolean,
  by: Actor,
): Promise<void> {
  // Once: a repeated ask finds the link already checked and leaves that answer.
  const [done] = await scope.tx
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.subjectId, link.id),
        eq(schema.events.type, 'quote.link_classified'),
      ),
    )
    .limit(1);
  if (done) return;
  await appendEvent(scope, {
    type: 'quote.link_classified',
    actor: by,
    subjectId: link.id,
    payload: { repair },
    idempotencyKey: `quote.link_classified:${link.id}`,
    jobId: link.jobId,
  });
}

/** Records that a link is held, once, so the hold stays until the desk checks and renews the link. */
async function holdLink(scope: BusinessScope, link: { id: string; jobId: string }, by: Actor): Promise<void> {
  const [done] = await scope.tx
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.subjectId, link.id),
        eq(schema.events.type, 'quote.link_held'),
      ),
    )
    .limit(1);
  if (done) return;
  await appendEvent(scope, {
    type: 'quote.link_held',
    actor: by,
    subjectId: link.id,
    payload: {},
    idempotencyKey: `quote.link_held:${link.id}`,
    jobId: link.jobId,
  });
}

/**
 * The link a quote is opened at. A quote has one: asked again, it answers the one it made. The
 * `payerToken` is the token the job's customer may be sent: null while the link is held for review, or
 * once a hand-off has made it a successor's, so no payer-facing message carries it.
 */
export async function createQuoteLink(
  scope: BusinessScope,
  input: { quoteId: string; by: Actor },
): Promise<QuoteLink & { payerToken: string | null; created: boolean }> {
  const [quote] = isUuid(input.quoteId)
    ? await scope.tx
        .select({ id: quotes.id, jobId: quotes.jobId })
        .from(quotes)
        .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.id, input.quoteId)))
        .for('update')
    : [];
  if (!quote) throw new QuoteNotFoundError(input.quoteId);
  const [held] = await scope.tx
    .select({ id: quoteLinks.id, token: quoteLinks.token })
    .from(quoteLinks)
    .where(and(eq(quoteLinks.businessId, scope.businessId), eq(quoteLinks.quoteId, quote.id)));
  // A new link is classified when it is made, as a repair's or not, except that a job that predates
  // intake recording and is still unclear gets its first link unchecked (not classified). A link
  // already held stays held, and a first link whose job `linkNeedsReview` says is unclear is held;
  // `reissueHeldLink` checks and renews a held link on the desk's word.
  const repair = await isRepairJob(scope, quote.jobId);
  if (repair) await openRepair(scope, quote.jobId, input.by);
  if (held) {
    // A link made before links were checked, whose customer may no longer hold the home, stays held
    // however often a quote is sent or prepared, until `reissueHeldLink` checks it.
    if (await linkNeedsReview(scope, quote.jobId))
      await holdLink(scope, { id: held.id, jobId: quote.jobId }, input.by);
    else if (repair || !(await jobPredatesIntake(scope, quote.jobId)))
      await classifyLink(scope, { id: held.id, jobId: quote.jobId }, repair, input.by);
    return {
      linkId: held.id,
      quoteId: quote.id,
      jobId: quote.jobId,
      token: held.token,
      payerToken: await tokenForPayer(scope, quote.jobId, held.token),
      created: false,
    };
  }

  const linkId = randomUUID();
  const token = newQuoteLinkToken(scope.businessId);
  await scope.tx
    .insert(quoteLinks)
    .values({ id: linkId, businessId: scope.businessId, quoteId: quote.id, token, createdBy: input.by });
  await appendEvent(scope, {
    type: 'quote.link_created',
    actor: input.by,
    subjectId: linkId,
    payload: { quoteId: quote.id },
    idempotencyKey: `quote.link_created:${quote.id}`,
    jobId: quote.jobId,
  });
  // Work placed at a let home has its record from intake, so a new link with none is an ordinary
  // quote. A job from before intake recorded repairs has no such record: its first link is held, like
  // an older one, while it is unclear (a landlord's job with no tenant at a home someone else now
  // holds, or one whose home once had a landlord and now has none), and the desk verifies it.
  if ((await jobPredatesIntake(scope, quote.jobId)) && (await linkNeedsReview(scope, quote.jobId)))
    await holdLink(scope, { id: linkId, jobId: quote.jobId }, input.by);
  // An older job with no repair is left unchecked even while its payer holds the home: that holder
  // is only a guess, and a later transfer must still find the link unclear and hold it.
  else if (repair || !(await jobPredatesIntake(scope, quote.jobId)))
    await classifyLink(scope, { id: linkId, jobId: quote.jobId }, repair, input.by);
  return {
    linkId,
    quoteId: quote.id,
    jobId: quote.jobId,
    token,
    payerToken: await tokenForPayer(scope, quote.jobId, token),
    created: true,
  };
}

/**
 * Whether the job was made before this business recorded repairs at intake, when a repair at a home
 * that has since changed hands cannot be told from an ordinary quote. The start is the moment the first
 * work was made by code that records them (`markRepairIntakeStarted`); until then no job is known to
 * have been recorded, so each counts as older and, if unclear, is held.
 */
async function jobPredatesIntake(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [job] = await scope.tx
    .select({ createdAt: jobs.createdAt })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job) return false;
  const from = await repairIntakeStartedAt(scope);
  return !from || job.createdAt < from;
}

/** The token when the job's customer may be given it, otherwise null. */
async function tokenForPayer(scope: BusinessScope, jobId: string, token: string): Promise<string | null> {
  const [job] = await scope.tx
    .select({ customer: jobs.customerPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  return job ? tokenForRecipient(scope, jobId, token, job.customer) : null;
}

/** The token when this person may be given it (not held for review, and the link theirs), otherwise null. */
export async function tokenForRecipient(
  scope: BusinessScope,
  jobId: string,
  token: string,
  partyId: string,
): Promise<string | null> {
  if (await linkNeedsReview(scope, jobId)) return null;
  return (await linkIsFor(scope, jobId, partyId)) ? token : null;
}

/**
 * Check a held link on someone's word that it is, or is not, a repair's, and replace its token so every
 * copy sent earlier opens nothing; the new token goes to whoever the checker says may have it. A repair's
 * link gets its record first. Returns the new token, or null when the job has no held link.
 */
export async function reissueHeldLink(
  scope: BusinessScope,
  input: { jobId: string; repair: boolean; by: Actor; recovery?: string },
): Promise<string | null> {
  // Taken before the hold is read, so of two first verifications the loser waits, then finds the
  // winner's release and does nothing, rather than both passing the check and one failing on the
  // reissue's fixed event key. An ordinary job has no repair row, so the link rows are the point
  // the two serialize on.
  await lockJobQuoteLinks(scope, input.jobId);
  const [held] = await scope.tx
    .select({ id: quoteLinks.id, quoteId: quoteLinks.quoteId })
    .from(quoteLinks)
    .innerJoin(quotes, and(eq(quotes.businessId, quoteLinks.businessId), eq(quotes.id, quoteLinks.quoteId)))
    .where(and(eq(quoteLinks.businessId, scope.businessId), eq(quotes.jobId, input.jobId)));
  if (!held || !(await linkNeedsReview(scope, input.jobId))) return null;
  if (input.repair) await openRepair(scope, input.jobId, input.by);
  const token = newQuoteLinkToken(scope.businessId);
  await scope.tx
    .update(quoteLinks)
    .set({ token })
    .where(and(eq(quoteLinks.businessId, scope.businessId), eq(quoteLinks.id, held.id)));
  await appendEvent(scope, {
    type: 'quote.link_rotated',
    actor: input.by,
    subjectId: held.id,
    payload: { quoteId: held.quoteId, ...(input.recovery ? { recovery: input.recovery } : {}) },
    idempotencyKey: `quote.link_rotated:${held.id}:reissued`,
    jobId: input.jobId,
  });
  await classifyLink(scope, { id: held.id, jobId: input.jobId }, input.repair, input.by);
  return token;
}

/**
 * Take the job's repair record (when it has one) and then its quote links for the rest of the
 * transaction, so a rotation cannot commit between the reads that decide on a link and the write that
 * relies on them. The record comes first because `linkIsFor` share-locks it and a desk verification
 * takes it before rotating: every caller that needs both reaches them in this one order. An ordinary
 * job has no record, so there the link rows are the only thing held.
 */
export async function lockJobQuoteLinks(scope: BusinessScope, jobId: string): Promise<void> {
  await repairRecordOf(scope, jobId, 'update');
  await scope.tx
    .select({ id: quoteLinks.id })
    .from(quoteLinks)
    .innerJoin(quotes, and(eq(quotes.businessId, quoteLinks.businessId), eq(quotes.id, quoteLinks.quoteId)))
    .where(and(eq(quoteLinks.businessId, scope.businessId), eq(quotes.jobId, jobId)))
    .for('update', { of: quoteLinks });
}

/**
 * A new token for every quote link of a job, so a copy of the old link opens nothing. A link names no
 * person, so this is how a repair's access moves from one holder to the next. `generation` tells
 * one change of holder from another and from a retry of the same one.
 */
export async function rotateJobQuoteLinks(
  scope: BusinessScope,
  input: { jobId: string; generation: string; by: Actor; recovery?: string; repair?: boolean },
): Promise<number> {
  await lockJobQuoteLinks(scope, input.jobId);
  const links = await scope.tx
    .select({ id: quoteLinks.id, quoteId: quoteLinks.quoteId })
    .from(quoteLinks)
    .innerJoin(quotes, and(eq(quotes.businessId, quoteLinks.businessId), eq(quotes.id, quoteLinks.quoteId)))
    .where(and(eq(quoteLinks.businessId, scope.businessId), eq(quotes.jobId, input.jobId)));
  for (const link of links) {
    await scope.tx
      .update(quoteLinks)
      .set({ token: newQuoteLinkToken(scope.businessId) })
      .where(and(eq(quoteLinks.businessId, scope.businessId), eq(quoteLinks.id, link.id)));
    await appendEvent(scope, {
      type: 'quote.link_rotated',
      actor: input.by,
      subjectId: link.id,
      payload: { quoteId: link.quoteId, ...(input.recovery ? { recovery: input.recovery } : {}) },
      idempotencyKey: `quote.link_rotated:${link.id}:${input.generation}`,
      jobId: input.jobId,
    });
    // `repair` says what the desk checked the job to be: a hand-off of a repair's sign-off (the default),
    // or a verified ordinary quote, whether the rotation is the desk's hand-off or a re-verification.
    // The new token is for the person the desk then sends it to.
    await classifyLink(scope, { id: link.id, jobId: input.jobId }, input.repair ?? true, input.by);
  }
  return links.length;
}

/** The link a token opens, in this business. Null for a token this business never issued. */
export async function findQuoteLink(
  scope: BusinessScope,
  token: string,
  lock?: 'share' | 'update',
): Promise<QuoteLink | null> {
  if (businessOfQuoteLinkToken(token) !== scope.businessId) return null;
  const query = scope.tx
    .select({
      linkId: quoteLinks.id,
      quoteId: quoteLinks.quoteId,
      jobId: quotes.jobId,
      token: quoteLinks.token,
    })
    .from(quoteLinks)
    .innerJoin(quotes, and(eq(quotes.businessId, quoteLinks.businessId), eq(quotes.id, quoteLinks.quoteId)))
    .where(and(eq(quoteLinks.businessId, scope.businessId), eq(quoteLinks.token, token)));
  if (!lock) return (await query)[0] ?? null;
  // Held to the end of the transaction, so a renewal of the token waits for what is done on it. The
  // repair's record is locked before the link row, the order a hand-off takes them in.
  const [seen] = await query;
  if (!seen) return null;
  // A request that goes on to write takes the write locks at once: two that each held a share lock
  // and then waited to upgrade it would deadlock on each other.
  if (lock === 'update') await lockJobQuoteLinks(scope, seen.jobId);
  else await repairRecordOf(scope, seen.jobId, 'share');
  const [row] = await query.for(lock, { of: quoteLinks });
  return row ?? null;
}

export interface PriceLock {
  state: PriceLockState;
  openedAt: Date | null;
  lockedUntil: Date | null;
}

const NOT_OPENED: PriceLock = { state: 'unopened', openedAt: null, lockedUntil: null };

/** A version's price lock as it stands at `now`. */
export async function loadPriceLock(
  scope: BusinessScope,
  quoteVersionId: string,
  now: Date = new Date(),
): Promise<PriceLock> {
  const [lock] = await scope.tx
    .select({ openedAt: quotePriceLocks.openedAt, lockedUntil: quotePriceLocks.lockedUntil })
    .from(quotePriceLocks)
    .where(
      and(
        eq(quotePriceLocks.businessId, scope.businessId),
        eq(quotePriceLocks.quoteVersionId, quoteVersionId),
      ),
    );
  return lock ? { ...lock, state: priceLockState(lock, now) } : NOT_OPENED;
}

/**
 * The customer has opened this version of their quote. The first open starts its price lock; every
 * later one changes nothing. Only an approved version is the customer's to open.
 */
export async function recordQuoteOpened(
  scope: BusinessScope,
  version: { id: string; jobId: string; totalPence: number; status: string },
  now: Date = new Date(),
): Promise<PriceLock> {
  const standing = await loadPriceLock(scope, version.id, now);
  if (standing.state !== 'unopened' || version.status !== 'approved') return standing;
  const lockId = randomUUID();
  const lockedUntil = priceLockExpiry(now, version.totalPence);
  await scope.tx.insert(quotePriceLocks).values({
    id: lockId,
    businessId: scope.businessId,
    quoteVersionId: version.id,
    openedAt: now,
    lockedUntil,
  });
  await appendEvent(scope, {
    type: 'quote.price_locked',
    actor: 'system:quote-page',
    subjectId: lockId,
    payload: { quoteVersionId: version.id, lockedUntil: lockedUntil.toISOString() },
    idempotencyKey: `quote.price_locked:${version.id}`,
    occurredAt: now,
    jobId: version.jobId,
  });
  return { state: 'live', openedAt: now, lockedUntil };
}

/**
 * The link a job's quote is opened at, in this business, as `forParty` (the job's customer unless
 * named) may be sent or shown it. Null while the job has no quote link, and for a repair whose link
 * now belongs to someone the sign-off was handed to: the payer is never given a successor's credential.
 */
export async function findQuoteLinkForJob(
  scope: BusinessScope,
  jobId: string,
  forParty?: string,
): Promise<QuoteLink | null> {
  if (!isUuid(jobId)) return null;
  const [row] = await scope.tx
    .select({
      linkId: quoteLinks.id,
      quoteId: quoteLinks.quoteId,
      jobId: quotes.jobId,
      token: quoteLinks.token,
      customer: jobs.customerPartyId,
    })
    .from(quoteLinks)
    .innerJoin(quotes, and(eq(quotes.businessId, quoteLinks.businessId), eq(quotes.id, quoteLinks.quoteId)))
    .innerJoin(jobs, and(eq(jobs.businessId, quotes.businessId), eq(jobs.id, quotes.jobId)))
    .where(and(eq(quoteLinks.businessId, scope.businessId), eq(quotes.jobId, jobId)));
  if (!row || (await linkNeedsReview(scope, jobId))) return null;
  if (!(await linkIsFor(scope, jobId, forParty ?? row.customer))) return null;
  return { linkId: row.linkId, quoteId: row.quoteId, jobId: row.jobId, token: row.token };
}

/**
 * Where a customer's quote link stands, as her page would answer her:
 *
 * - `open`: an approved version of the current scope stands with nothing pending on it; she can
 *   book and pay on the link.
 * - `expired`: that version's price lock has lapsed; the page offers its refresh.
 * - `repricing`: the approved version is hidden and a newer draft is on its way to being approved
 *   (a re-price after she changed the work); the new price is sent to her when it is.
 * - `frozen`: the approved version is hidden and a person has to decide before it opens: a possible
 *   change of scope held for Ben, a message nobody has placed. Nothing changes until he acts.
 * - `accepted`: the job is booked or further on.
 * - `none`: no version has been approved for her yet.
 *
 * The page shows `repricing` and `frozen` alike as being updated; the desk tells them apart so it
 * never sends her to a link that will not let her book, and never promises "shortly" for a person.
 */
export type QuoteLinkStanding = 'open' | 'expired' | 'repricing' | 'frozen' | 'accepted' | 'none';

/** The job stages in which a quote is still to be booked. */
export const BEFORE_BOOKING: readonly JobStage[] = ['enquiry', 'scoping', 'quoted'];

/**
 * A job's quote link as it stands at `now`. `answering` names the customer turns the desk is
 * answering right now, which do not count against the link (`hasPendingQuoteInput`).
 */
export async function quoteLinkStandingOf(
  scope: BusinessScope,
  jobId: string,
  now: Date = new Date(),
  answering: readonly string[] = [],
): Promise<{ standing: QuoteLinkStanding; versionId: string | null }> {
  const { jobs, quoteVersions } = schema;
  if (!isUuid(jobId)) return { standing: 'none', versionId: null };
  const [job] = await scope.tx
    .select({ stage: jobs.stage, scopeVersion: jobs.scopeVersion })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job) return { standing: 'none', versionId: null };
  const versions = await scope.tx
    .select({
      id: quoteVersions.id,
      status: quoteVersions.status,
      scopeVersion: quoteVersions.scopeVersion,
      versionNo: quoteVersions.versionNo,
      approvedAt: quoteVersions.approvedAt,
      pricing: quoteVersions.pricing,
    })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quotes.jobId, jobId)))
    .orderBy(desc(quoteVersions.versionNo));
  const approved = versions.find((version) => version.status === 'approved') ?? null;
  if (!BEFORE_BOOKING.includes(job.stage))
    return { standing: approved ? 'accepted' : 'none', versionId: approved?.id ?? null };
  if (
    approved &&
    approved.scopeVersion === job.scopeVersion &&
    !(await hasPendingQuoteInput(scope, jobId, approved.id, { answering }))
  ) {
    const lock = await loadPriceLock(scope, approved.id, now);
    return { standing: lock.state === 'lapsed' ? 'expired' : 'open', versionId: approved.id };
  }
  // Nothing approved has ever stood: there is no link to speak of yet.
  const replaced = versions.find((version) => version.status === 'superseded' && version.approvedAt);
  if (!approved && !replaced) return { standing: 'none', versionId: null };
  const redraft = versions.find(
    (version) =>
      version.scopeVersion === job.scopeVersion &&
      (version.status === 'draft' || version.status === 'held') &&
      (!approved || version.versionNo > approved.versionNo),
  );
  return {
    // A re-price held for its check is with a person too: no new link is on its way by itself.
    standing:
      redraft && !awaitsRelease(redraft) && !(await quoteHeldForPerson(scope, jobId))
        ? 'repricing'
        : 'frozen',
    versionId: approved?.id ?? redraft?.id ?? null,
  };
}
