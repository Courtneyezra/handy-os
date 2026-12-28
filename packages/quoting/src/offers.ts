/**
 * The Offers setting (`marketing.offers`): its one setter and the one writer of a job's offer tag. The
 * reader is @handy-os/desk's (`readOffers`, `readLiveOffer`), where the desk's knowledge token also
 * reads it, and is re-exported here.
 *
 * The record and its pure rules are in @handy-os/contracts (`offers.ts`). An offer is live while now
 * is inside its dates, worked out on each read, so there is no clock or job that switches one on or
 * off. A business with no row holds `DEFAULT_OFFERS`, the default calendar (the ended Christmas offer, then the New Year offer); a saved list takes its place.
 */
import { liveOffer, OfferFilledWords, OffersSetting, type Actor, type Offer } from '@handy-os/contracts';
import { readOffers } from '@handy-os/desk';
import { appendEvent, schema, writeSetting, type BusinessScope } from '@handy-os/db';
import { and, eq, isNull, sql } from 'drizzle-orm';

const { jobs } = schema;

export { readOffers, readLiveOffer } from '@handy-os/desk';

/**
 * One lock per business for every read–validate–write of the Offers record: a manual save, End now and
 * an approved draft each read the calendar, check it and write the whole list back, so two at once
 * would keep only the later write. Held to the end of the transaction; taking it twice is harmless.
 */
export const lockOffers = (scope: BusinessScope) =>
  scope.tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`marketing.offers:${scope.businessId}`}))`);

/** The offer a key names, live or not. */
export async function loadOfferByKey(scope: BusinessScope, key: string): Promise<Offer | null> {
  return (await readOffers(scope)).offers.find((offer) => offer.key === key) ?? null;
}

/** The words of each offer the code filled the gift's minimum into; none when nothing was recorded. */
export async function readOfferFilledWords(scope: BusinessScope): Promise<OfferFilledWords> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(
        eq(schema.settings.businessId, scope.businessId),
        eq(schema.settings.key, 'marketing.offer_filled_words'),
      ),
    );
  const parsed = OfferFilledWords.safeParse(row?.value);
  return parsed.success ? parsed.data : {};
}

export async function setOfferFilledWords(
  scope: BusinessScope,
  value: OfferFilledWords,
  by: Actor,
  at: Date,
): Promise<void> {
  await writeSetting(scope, {
    key: 'marketing.offer_filled_words',
    value: OfferFilledWords.parse(value),
    by,
    reason: 'Words filled from the gift minimum',
    at,
  });
}

export class OffersSettingError extends Error {
  constructor(reason: string) {
    super(`marketing.offers: ${reason}`);
    this.name = 'OffersSettingError';
  }
}

/** Set the business's offers. Refuses overlapping offers and an end before a start. */
export async function setOffers(
  scope: BusinessScope,
  value: unknown,
  by: Actor,
  reason?: string | null,
  at?: Date,
): Promise<{ changed: boolean }> {
  const parsed = OffersSetting.safeParse(value);
  if (!parsed.success) throw new OffersSettingError(parsed.error.issues.map((i) => i.message).join('; '));
  const { changed } = await writeSetting(scope, {
    key: 'marketing.offers',
    value: parsed.data,
    by,
    reason,
    ...(at ? { at } : {}),
  });
  return { changed };
}

/**
 * End an offer now. Quotes already sent keep their gift to the advertised closing moment
 * (`offerHonoursQuote`); nothing quoted after this has it.
 */
export async function endOfferNow(
  scope: BusinessScope,
  key: string,
  by: Actor,
  now: Date,
): Promise<{ changed: boolean }> {
  await lockOffers(scope);
  const current = await readOffers(scope);
  const offer = current.offers.find((o) => o.key === key);
  if (!offer) throw new OffersSettingError(`no offer is called ${key}`);
  if (offer.endedAt || now.getTime() >= Date.parse(offer.end)) return { changed: false };
  return setOffers(
    scope,
    { offers: current.offers.map((o) => (o.key === key ? { ...o, endedAt: now.toISOString() } : o)) },
    by,
    `${offer.name} ended early`,
    now,
  );
}

/** The offer a job came from, or null. */
export async function offerKeyOfJob(scope: BusinessScope, jobId: string): Promise<string | null> {
  const [row] = await scope.tx
    .select({ offerKey: jobs.offerKey })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  return row?.offerKey ?? null;
}

/**
 * Tag a job with the offer its customer came from: once per job, so a second tag, a replay or a
 * different offer later changes nothing. `source` is how the desk learned it. With `whileLive` the
 * offer must be live at `at` (the customer's own words are read now); without it the key was
 * already checked live when the form or message arrived, and the job may be opened a moment later.
 */
export async function tagJobWithOffer(
  scope: BusinessScope,
  input: {
    jobId: string;
    offerKey: string;
    source: 'form' | 'whatsapp' | 'lead';
    by: Actor;
    at: Date;
    whileLive: boolean;
  },
): Promise<{ tagged: boolean; offer: Offer | null }> {
  const offer = await loadOfferByKey(scope, input.offerKey);
  if (!offer) return { tagged: false, offer: null };
  if (input.whileLive && liveOffer({ offers: [offer] }, input.at)?.key !== offer.key)
    return { tagged: false, offer };
  const done = await scope.tx
    .update(jobs)
    .set({ offerKey: offer.key })
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId), isNull(jobs.offerKey)))
    .returning({ id: jobs.id });
  if (!done.length) return { tagged: false, offer };
  await appendEvent(scope, {
    type: 'job.offer_tagged',
    actor: input.by,
    subjectId: input.jobId,
    payload: { offerKey: offer.key, source: input.source },
    idempotencyKey: `job.offer_tagged:${input.jobId}`,
    occurredAt: input.at,
    jobId: input.jobId,
  });
  return { tagged: true, offer };
}
