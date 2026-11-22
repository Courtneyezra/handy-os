/**
 * What the customer is told by customer picks (@handy-os/orchestration `picks.ts`), in the
 * business's "we" voice, through the one outbound gate as `system.notification` on WhatsApp:
 *
 *   booked_instant  they booked Handy's price as the first available handyman and paid: booked, and
 *                   we tell them who is coming once one of our handymen takes it. No name, no figure.
 *   prices_coming   an unclear job had no offer in its first ten minutes: prices from our handymen
 *                   are on their way. No figure, no date.
 *   offer_arrived   a named offer worth hearing of (the subject is the offer): "Joel can do it Tue 13
 *                   Oct for £210. See your options: <link>". At most one a job: its key is the job's.
 *   offers_roundup  the 20-minute offers window closed with two or more offers standing (the subject
 *                   is the job): "You now have 3 options for your job, from £194. See them: <link>".
 *                   At most one a job.
 *
 * The two offer messages are read when they go, not when they were queued: an offer no longer
 * standing, fewer than two standing at the roundup, or a job booked or ended since, and nothing is
 * sent. Their link is the job's own quote link, the one its price page went out on.
 *
 * The handyman's name, once one holds the job, is `customer.handyman_assigned`'s message. None of
 * these has an approved template: once their 24-hour window has shut, the notice is held for Ben
 * (`message_unsent`), who tells them himself. Run twice, it sends once.
 */
import {
  greetingFirstName,
  quoteLinkPath,
  systemActor,
  type PicksCustomerNoticeKind,
} from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { raiseMessageUnsent } from '@handy-os/desk';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { sendMessage, type GateDeps, type SendResult } from './gate';
import { originOf } from './handyman-notice';
import { customerInputSequence } from './inbound-currentness';
import { ENDED_JOB_STAGES } from './live-jobs';

export type { PicksCustomerNoticeKind };

/** The fixed words of the notices that carry no figure. */
export const PICKS_CUSTOMER_WORDS = {
  booked_instant:
    "You're booked and paid. We'll tell you who's coming as soon as one of our handymen takes the job.",
  prices_coming:
    "Prices are on their way from our handymen. We'll message you as soon as the first one comes in.",
} as const satisfies Partial<Record<PicksCustomerNoticeKind, string>>;

const DAY = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

/** A day as the customer reads it: "Tue 13 Oct". The day is a date, not a moment, so no zone moves it. */
export const offerDayWords = (day: string): string =>
  DAY.format(new Date(`${day}T12:00:00Z`)).replace(/,/g, '');

/** A price as the customer reads it: "£210", or "£210.50" were it ever not whole pounds. */
export const offerPriceWords = (pence: number): string =>
  `£${pence % 100 === 0 ? String(pence / 100) : (pence / 100).toFixed(2)}`;

/** "Joel can do it Tue 13 Oct for £210. See your options: <link>" */
export const offerArrivedWords = (
  offer: { firstName: string; day: string; pricePence: number },
  link: string,
) =>
  `${offer.firstName} can do it ${offerDayWords(offer.day)} for ${offerPriceWords(offer.pricePence)}. See your options: ${link}`;

/** "You now have 3 options for your job, from £194. See them: <link>" */
export const offersRoundupWords = (count: number, fromPence: number, link: string) =>
  `You now have ${count} options for your job, from ${offerPriceWords(fromPence)}. See them: ${link}`;

const NOTIFIER = systemActor('notification');
const QUIET_REFUSALS = new Set(['person_in_control', 'opted_out', 'no_address']);
const ENDED: readonly string[] = ENDED_JOB_STAGES;
/** Stages a job is still open for offers in: past them it is booked or ended, and offers are not news. */
const OPEN_STAGES: readonly string[] = ['enquiry', 'scoping', 'chat_scoping', 'quoted'];
const OFFER_KINDS = new Set<PicksCustomerNoticeKind>(['offer_arrived', 'offers_roundup']);

/** The gate's key: one a claim or a job, and for the two offer messages, one a job whatever the offer. */
export const picksNoticeKey = (input: { jobId: string; kind: PicksCustomerNoticeKind; subjectId: string }) =>
  `customer.picks.${input.kind}:${input.kind === 'offer_arrived' ? input.jobId : input.subjectId}`;

export type PicksCustomerNoticeResult =
  SendResult | { outcome: 'skipped'; reason: 'not_current' | 'no_link' | 'providers_unconfigured' };

/** The job's quote link, as the customer opens it, or null without a link or a public origin. */
async function quoteLinkOf(scope: BusinessScope, jobId: string, webBaseUrl?: string): Promise<string | null> {
  const origin = webBaseUrl?.replace(/\/+$/, '') || (await originOf(scope));
  if (!origin) return null;
  const [link] = await scope.tx
    .select({ token: schema.quoteLinks.token })
    .from(schema.quoteLinks)
    .innerJoin(
      schema.quotes,
      and(
        eq(schema.quotes.businessId, schema.quoteLinks.businessId),
        eq(schema.quotes.id, schema.quoteLinks.quoteId),
      ),
    )
    .where(and(eq(schema.quoteLinks.businessId, scope.businessId), eq(schema.quotes.jobId, jobId)));
  return link ? `${origin}${quoteLinkPath(link.token)}` : null;
}

/** The offers standing on the job now, with each handyman's name. */
async function standingOffersOf(scope: BusinessScope, jobId: string, now: Date) {
  return scope.tx
    .select({
      id: schema.jobOffers.id,
      pricePence: schema.jobOffers.pricePence,
      day: schema.jobOffers.day,
      name: schema.parties.displayName,
    })
    .from(schema.jobOffers)
    .innerJoin(
      schema.parties,
      and(
        eq(schema.parties.businessId, schema.jobOffers.businessId),
        eq(schema.parties.id, schema.jobOffers.contractorPartyId),
      ),
    )
    .where(
      and(
        eq(schema.jobOffers.businessId, scope.businessId),
        eq(schema.jobOffers.jobId, jobId),
        eq(schema.jobOffers.status, 'standing'),
        gt(schema.jobOffers.expiresAt, now),
      ),
    );
}

/** Whether a handyman already holds the job: booked through an offer, or claimed at Handy's price. */
async function heldByAHandyman(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [lead] = await scope.tx
    .select({ id: schema.assignments.id })
    .from(schema.assignments)
    .where(
      and(
        eq(schema.assignments.businessId, scope.businessId),
        eq(schema.assignments.jobId, jobId),
        eq(schema.assignments.role, 'lead'),
        isNull(schema.assignments.releasedAt),
      ),
    );
  return Boolean(lead);
}

/**
 * The words of an offer message as things stand, or null when there is nothing to tell: the offer is
 * no longer standing, fewer than two stand at the roundup, or the job has been booked since.
 */
async function offerWords(
  scope: BusinessScope,
  input: { jobId: string; kind: PicksCustomerNoticeKind; subjectId: string },
  stage: string,
  now: Date,
  webBaseUrl?: string,
): Promise<{ body: string } | { body: null; why: 'not_current' | 'no_link' }> {
  if (!OPEN_STAGES.includes(stage) || (await heldByAHandyman(scope, input.jobId)))
    return { body: null, why: 'not_current' };
  const standing = await standingOffersOf(scope, input.jobId, now);
  let words: ((link: string) => string) | null = null;
  if (input.kind === 'offer_arrived') {
    const offer = standing.find((o) => o.id === input.subjectId);
    if (offer)
      words = (link) =>
        offerArrivedWords(
          {
            firstName: greetingFirstName(offer.name) ?? 'A handyman',
            day: offer.day,
            pricePence: offer.pricePence,
          },
          link,
        );
  } else if (standing.length >= 2) {
    const from = Math.min(...standing.map((o) => o.pricePence));
    words = (link) => offersRoundupWords(standing.length, from, link);
  }
  if (!words) return { body: null, why: 'not_current' };
  const link = await quoteLinkOf(scope, input.jobId, webBaseUrl);
  if (!link) return { body: null, why: 'no_link' };
  return { body: words(link) };
}

export async function sendPicksCustomerNotice(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; kind: PicksCustomerNoticeKind; subjectId: string },
  deps: Omit<GateDeps, 'providers'> & {
    providers: GateDeps['providers'] | null;
    /** The public site's origin the quote link is under; the business's `app.public_origin` when not given. */
    webBaseUrl?: string;
  },
): Promise<PicksCustomerNoticeResult> {
  const { webBaseUrl, ...gateDeps } = deps;
  const key = picksNoticeKey(input);
  const now = deps.now?.() ?? new Date();
  const prepared = await withBusiness(db, context, async (scope) => {
    const [job] = await scope.tx
      .select({ customerPartyId: schema.jobs.customerPartyId, stage: schema.jobs.stage })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, input.jobId)));
    if (!job || ENDED.includes(job.stage)) return null;
    const body = OFFER_KINDS.has(input.kind)
      ? await offerWords(scope, input, job.stage, now, webBaseUrl)
      : { body: PICKS_CUSTOMER_WORDS[input.kind as keyof typeof PICKS_CUSTOMER_WORDS] };
    return {
      customerPartyId: job.customerPartyId,
      body,
      preparedThrough: await customerInputSequence(scope, job.customerPartyId),
    };
  });
  if (!prepared || (prepared.body.body === null && prepared.body.why === 'not_current'))
    return { outcome: 'skipped', reason: 'not_current' };
  const hold = (refusal: string) =>
    withBusiness(db, context, (scope) =>
      raiseMessageUnsent(scope, {
        jobId: input.jobId,
        key,
        refusal: `picks_${input.kind}_${refusal}`,
        by: NOTIFIER,
        ...(deps.now ? { at: deps.now() } : {}),
      }),
    );
  if (prepared.body.body === null) {
    // Nothing to link the customer to: Ben tells them himself.
    await hold('no_link');
    return { outcome: 'skipped', reason: 'no_link' };
  }
  if (!gateDeps.providers) {
    await hold('providers_unconfigured');
    return { outcome: 'skipped', reason: 'providers_unconfigured' };
  }
  const result = await sendMessage(
    db,
    context,
    {
      sender: 'system.notification',
      preparedThrough: prepared.preparedThrough,
      approver: NOTIFIER,
      toPartyId: prepared.customerPartyId,
      channel: 'whatsapp',
      body: prepared.body.body,
      jobId: input.jobId,
      idempotencyKey: key,
    },
    { ...gateDeps, providers: gateDeps.providers },
  );
  if (result.outcome === 'refused' && !QUIET_REFUSALS.has(result.reason)) await hold(result.reason);
  return result;
}
