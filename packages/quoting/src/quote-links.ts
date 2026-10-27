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
import { isUuid, type Actor } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { priceLockExpiry, priceLockState, type PriceLockState } from '@handy-os/domain';
import { and, eq } from 'drizzle-orm';

const { quoteLinks, quotePriceLocks, quotes } = schema;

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

/** The link a quote is opened at. A quote has one: asked again, it answers the one it made. */
export async function createQuoteLink(
  scope: BusinessScope,
  input: { quoteId: string; by: Actor },
): Promise<QuoteLink & { created: boolean }> {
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
  if (held)
    return { linkId: held.id, quoteId: quote.id, jobId: quote.jobId, token: held.token, created: false };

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
  return { linkId, quoteId: quote.id, jobId: quote.jobId, token, created: true };
}

/** The link a token opens, in this business. Null for a token this business never issued. */
export async function findQuoteLink(scope: BusinessScope, token: string): Promise<QuoteLink | null> {
  if (businessOfQuoteLinkToken(token) !== scope.businessId) return null;
  const [row] = await scope.tx
    .select({
      linkId: quoteLinks.id,
      quoteId: quoteLinks.quoteId,
      jobId: quotes.jobId,
      token: quoteLinks.token,
    })
    .from(quoteLinks)
    .innerJoin(quotes, and(eq(quotes.businessId, quoteLinks.businessId), eq(quotes.id, quoteLinks.quoteId)))
    .where(and(eq(quoteLinks.businessId, scope.businessId), eq(quoteLinks.token, token)));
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

/** The link a job's quote is opened at, in this business. Null while the job has no quote link. */
export async function findQuoteLinkForJob(scope: BusinessScope, jobId: string): Promise<QuoteLink | null> {
  if (!isUuid(jobId)) return null;
  const [row] = await scope.tx
    .select({
      linkId: quoteLinks.id,
      quoteId: quoteLinks.quoteId,
      jobId: quotes.jobId,
      token: quoteLinks.token,
    })
    .from(quoteLinks)
    .innerJoin(quotes, and(eq(quotes.businessId, quoteLinks.businessId), eq(quotes.id, quoteLinks.quoteId)))
    .where(and(eq(quoteLinks.businessId, scope.businessId), eq(quotes.jobId, jobId)));
  return row ?? null;
}
