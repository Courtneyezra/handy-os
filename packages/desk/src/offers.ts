/**
 * The business's seasonal offers as the desk reads them (`marketing.offers`). Every part of the system
 * reads the one record: the desk's knowledge token, the intake that tags a contact, the quote's gift
 * and the website's public read. The setter and the job tag are @handy-os/quoting's.
 */
import { DEFAULT_OFFERS, liveOffer, OffersSetting, type Offer } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';

/** The business's offers: its own row when it holds a valid one, only an absent row holds the default calendar (`DEFAULT_OFFERS`); a saved list replaces it, and an unreadable one advertises nothing. */
export async function readOffers(scope: BusinessScope): Promise<OffersSetting> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, 'marketing.offers')),
    );
  if (!row) return DEFAULT_OFFERS;
  const parsed = OffersSetting.safeParse(row.value);
  // An unreadable row advertises nothing: an offer is the business's promise, so none is guessed.
  return parsed.success ? parsed.data : { offers: [] };
}

/** The offer live at `now`, or null. */
export async function readLiveOffer(scope: BusinessScope, now: Date): Promise<Offer | null> {
  return liveOffer(await readOffers(scope), now);
}
