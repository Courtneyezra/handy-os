/**
 * The welcome gift (the old app's welcome offer, handyservices-app `server/welcome-gift.ts`): an
 * eligible customer picks one small job, done free on the same visit as their quoted work.
 *
 * Every rule is the business's setting (`quoting.welcome_gift`, the old app's values by default).
 * The pool is the business's own fixed-price services, at their list price, short enough to fit
 * in, within the assigned handyman's skills. Quoted categories are excluded when configured.
 * The page shows the pool; the checkout names one gift, and it is checked here again, so a pick
 * the page no longer offers is refused. Nothing here prices the customer's quote: the gift is £0
 * to them, and its list price is what the business gives (`postWelcomeGift` in the money package).
 *
 * Every check fails closed: a customer whose history cannot be read is not offered a gift.
 */
import type { JobCategory, WelcomeGiftGrant } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { vatWithin } from '@handy-os/domain';
import { and, asc, eq, gt, inArray, isNotNull, lte, ne, or } from 'drizzle-orm';
import { loadWelcomeGiftConfig } from './quote-agent-settings';
import type { QuoteLineView } from './quotes';
import { isServiceOptionLine } from './service-options';

const { contractorProfiles, checkouts, jobs, parties, payments, skus } = schema;

/** One small job the customer may pick. */
export interface WelcomeGiftOption {
  id: string;
  label: string;
  category: JobCategory;
  listPricePence: number;
  minutes: number;
}

export interface WelcomeGiftOffer {
  options: WelcomeGiftOption[];
  /** The lines kept must come to this, VAT included, for the gift to stay on the visit. */
  minQuotePence: number;
}

/** The gift named is not one this customer and these lines can have. */
export class WelcomeGiftUnavailableError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'WelcomeGiftUnavailableError';
  }
}

type GiftVersion = { lines: ReadonlyArray<Pick<QuoteLineView, 'category' | 'priceBasis' | 'linePence'>> };

interface GiftCustomer {
  /** The quote whose categories are excluded when the business enables that rule. */
  version: GiftVersion;
  jobId: string;
  customerPartyId: string;
  handymanPartyId: string | null;
}

/** The customer and every party merged with them: one person, however many records they came in on. */
async function samePerson(scope: BusinessScope, partyId: string): Promise<string[]> {
  const [party] = await scope.tx
    .select({ mergedInto: parties.mergedIntoPartyId })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)));
  const root = party?.mergedInto ?? partyId;
  const merged = await scope.tx
    .select({ id: parties.id })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.mergedIntoPartyId, root)));
  return [...new Set([partyId, root, ...merged.map((row) => row.id)])];
}

/**
 * Whether this customer has had their gift, or a paid job, from the business already: a payment on
 * any other job of theirs (a carried-over job included), or a gift on another job's checkout that
 * is paid or still open.
 */
export async function hadWelcomeOrPaidJob(
  scope: BusinessScope,
  input: { customerPartyId: string; jobId: string },
): Promise<boolean> {
  const people = await samePerson(scope, input.customerPartyId);
  const others = await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        inArray(jobs.customerPartyId, people),
        ne(jobs.id, input.jobId),
      ),
    );
  if (!others.length) return false;
  const ids = others.map((row) => row.id);
  const [paid] = await scope.tx
    .select({ id: payments.id })
    .from(payments)
    .where(and(eq(payments.businessId, scope.businessId), inArray(payments.jobId, ids)))
    .limit(1);
  if (paid) return true;
  const [gifted] = await scope.tx
    .select({ id: checkouts.id })
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        inArray(checkouts.jobId, ids),
        isNotNull(checkouts.welcomeGift),
        or(eq(checkouts.status, 'paid'), eq(checkouts.status, 'open')),
      ),
    )
    .limit(1);
  return Boolean(gifted);
}

/** Eligible services within the assigned handyman's skills, subject to the configured category exclusion. */
export async function welcomeGiftPool(
  scope: BusinessScope,
  version: GiftVersion,
  maxMinutes: number,
  handymanPartyId: string | null,
  excludeQuotedCategories: boolean,
): Promise<WelcomeGiftOption[]> {
  if (!handymanPartyId) return [];
  const [profile] = await scope.tx
    .select({ skills: contractorProfiles.skills })
    .from(contractorProfiles)
    .where(
      and(
        eq(contractorProfiles.businessId, scope.businessId),
        eq(contractorProfiles.partyId, handymanPartyId),
      ),
    );
  if (!profile?.skills.length) return [];
  const quoted = new Set<string>(
    version.lines.filter((line) => !isServiceOptionLine(line)).map((line) => line.category),
  );
  const rows = await scope.tx
    .select({
      id: skus.id,
      name: skus.name,
      category: skus.category,
      pricePence: skus.pricePence,
      scheduleMinutes: skus.scheduleMinutes,
    })
    .from(skus)
    .where(
      and(
        eq(skus.businessId, scope.businessId),
        eq(skus.kind, 'service'),
        eq(skus.shape, 'fixed'),
        eq(skus.isActive, true),
        gt(skus.pricePence, 0),
        gt(skus.scheduleMinutes, 0),
        lte(skus.scheduleMinutes, maxMinutes),
      ),
    )
    .orderBy(asc(skus.name));
  return rows
    .filter(
      (row) =>
        profile.skills.includes(row.category) && (!excludeQuotedCategories || !quoted.has(row.category)),
    )
    .map((row) => ({
      id: row.id,
      label: row.name,
      category: row.category,
      listPricePence: row.pricePence!,
      minutes: row.scheduleMinutes!,
    }));
}

/**
 * The gift on offer to this customer for this quote, or null: the business has it off, they have
 * had a paid job or gift already when `firstTimeOnly` applies, the quote is below the floor,
 * or nothing fits.
 */
export async function welcomeGiftOffer(
  scope: BusinessScope,
  input: GiftCustomer,
): Promise<WelcomeGiftOffer | null> {
  const config = await loadWelcomeGiftConfig(scope);
  if (!config.enabled) return null;
  if (sumOf(input.version.lines.filter((line) => !isServiceOptionLine(line))) < config.minQuotePence)
    return null;
  if (config.firstTimeOnly && (await hadWelcomeOrPaidJob(scope, input))) return null;
  const options = await welcomeGiftPool(
    scope,
    input.version,
    config.maxMinutes,
    input.handymanPartyId,
    config.excludeQuotedCategories,
  );
  return options.length ? { options, minQuotePence: config.minQuotePence } : null;
}

/**
 * The gift the customer picked, checked again and frozen for the checkout. Refused when it is not
 * on offer to them now, or when the lines they keep come to less than the floor.
 */
export async function grantWelcomeGift(
  scope: BusinessScope,
  input: Omit<GiftCustomer, 'version'> & {
    version: {
      lines: ReadonlyArray<Pick<QuoteLineView, 'lineKey' | 'vatRateBps'> & GiftVersion['lines'][number]>;
    };
    giftId: string;
    acceptedLineKeys: readonly string[];
  },
): Promise<WelcomeGiftGrant> {
  const offer = await welcomeGiftOffer(scope, input);
  const option = offer?.options.find((o) => o.id === input.giftId);
  if (!offer || !option) throw new WelcomeGiftUnavailableError('that gift is not on offer');
  // The floor is on the work kept: a service option added to it is not the work.
  const kept = input.version.lines.filter(
    (line) => input.acceptedLineKeys.includes(line.lineKey) && !isServiceOptionLine(line),
  );
  if (sumOf(kept) < offer.minQuotePence)
    throw new WelcomeGiftUnavailableError('the jobs kept come to less than the gift needs');
  const { handymanPayBps } = await loadWelcomeGiftConfig(scope);
  // The work is taxed as the quote's own work would be; the customer is charged none of it.
  const rateBps = Math.max(0, ...kept.map((line) => line.vatRateBps));
  return {
    skuId: option.id,
    label: option.label,
    category: option.category,
    listPricePence: option.listPricePence,
    vatPence: vatWithin(option.listPricePence, rateBps),
    minutes: option.minutes,
    handymanPayBps,
  };
}

/** What the lines come to, VAT included, before any date tier: the floor is on the quote's own price. */
const sumOf = (lines: ReadonlyArray<{ linePence: number }>) =>
  lines.reduce((sum, line) => sum + line.linePence, 0);
