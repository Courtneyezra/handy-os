/**
 * What the customer is told by customer picks (@handy-os/orchestration `picks.ts`), in the
 * business's "we" voice, through the one outbound gate as `system.notification` on WhatsApp:
 *
 *   booked_instant  they booked Handy's price as the first available handyman and paid: booked, and
 *                   we tell them who is coming once one of our handymen takes it. No name, no figure.
 *                   Read when it goes: with a handyman holding the job by then, it says booked and
 *                   paid and promises nothing more. A payment for a job a handyman already holds
 *                   queues none: the booking's dated confirmation tells them.
 *   prices_coming   an unclear job had no offer in its first ten minutes: prices from our handymen
 *                   are on their way. No figure, no date.
 *   offer_arrived   a named handyman has sent his own price (the subject is the offer): his first
 *                   name and his rating, and the link to compare it. At most one a job: its key is
 *                   the job's.
 *   offers_roundup  the offers window closed with two or more offers standing (the subject is the
 *                   job): "2 of our handymen have now priced your job", and the link. At most one a job.
 *
 * So a job's customer hears of handymen's prices at most twice. Neither carries a price or a
 * handyman's day: the price is only on the quote page, and handymen are busy, so their timings are
 * never promised (the founder, 23 Nov 2026). The two offer messages are read when they go, not when
 * they were queued: an offer no longer standing, fewer than two standing at the roundup, or a job
 * booked or ended since, and nothing is sent. Their link is the job's own quote link, the one its
 * price page went out on.
 *
 * Inside the customer's 24-hour WhatsApp window the words go as free text. Once it has shut, the
 * gate sends the offer's proposed utility template (`handyman_price_arrived_v1`) once it is approved
 * and configured; until then, and always for the roundup and the other two, the notice is held for
 * Ben (`message_unsent`), who tells them himself. Run twice, it sends once.
 *
 * The handyman's name, once one holds the job, is `customer.handyman_assigned`'s message.
 */
import {
  greetingFirstName,
  PRICE_ARRIVED_TEMPLATE,
  quoteLinkPath,
  systemActor,
  type PicksCustomerNoticeKind,
} from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { raiseMessageUnsent } from '@handy-os/desk';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { carriesCustomerWords } from './approved-templates';
import { sendMessage, type GateDeps, type SendResult } from './gate';
import { originOf } from './handyman-notice';
import { customerInputSequence } from './inbound-currentness';
import { ENDED_JOB_STAGES } from './live-jobs';
import type { TemplateRef } from './providers/types';

export type { PicksCustomerNoticeKind };

/** The fixed words of the notices that carry no figure. */
export const PICKS_CUSTOMER_WORDS = {
  booked_instant:
    "You're booked and paid. We'll tell you who's coming as soon as one of our handymen takes the job.",
  prices_coming:
    "Prices are on their way from our handymen. We'll message you as soon as the first one comes in.",
} as const satisfies Partial<Record<PicksCustomerNoticeKind, string>>;

/** `booked_instant` once a handyman holds the job: who is coming is no longer ours to promise. */
export const BOOKED_WITH_A_HANDYMAN_WORDS = "You're booked and paid.";

/** How the customer's messages around the quote are signed. */
export const CUSTOMER_SIGN_OFF = 'Handy Services';

/**
 * A job's title as a customer message names it ("your *boiler service*"), or null when it has none
 * or it reads as a message rather than a title. Its first letter is lower case, unless the first
 * word is an abbreviation ("TV bracket").
 */
export function jobTopic(title: string | null | undefined): string | null {
  const trimmed = (title ?? '').trim().replace(/\s+/g, ' ');
  if (!trimmed || carriesCustomerWords(trimmed, new Set())) return null;
  const first = trimmed.split(' ')[0]!;
  return first.length > 1 && first === first.toUpperCase()
    ? trimmed
    : trimmed.charAt(0).toLowerCase() + trimmed.slice(1);
}

/** A handyman's rating as the customer reads it: "4.8", or "New" before anyone has rated him. */
export const ratingWords = (rating: number | null): string => (rating === null ? 'New' : rating.toFixed(1));

/**
 * A named handyman has sent his own price. No price and no day: the price is on the quote page.
 * With an instant price on the job, she is asked to compare the two.
 */
export const offerArrivedWords = (input: {
  firstName: string | null;
  handyman: string;
  rating: number | null;
  job: string | null;
  instant: boolean;
  link: string;
}) =>
  [
    `Good news${input.firstName ? `, ${input.firstName}` : ''}. *${input.handyman}* has looked at your photos and sent his price for your ${input.job ?? 'job'}. ⭐ ${ratingWords(input.rating)}`,
    `${input.instant ? 'Compare it with your instant price and book whichever suits you' : 'See it on your quote and book it if it suits you'}:\n👉 ${input.link}`,
    CUSTOMER_SIGN_OFF,
  ].join('\n\n');

/** The second and last message of handymen's prices: how many have priced the job. No figure. */
export const offersRoundupWords = (input: {
  firstName: string | null;
  count: number;
  instant: boolean;
  link: string;
}) =>
  [
    `Good news${input.firstName ? `, ${input.firstName}` : ''}. *${input.count} of our handymen* have now priced your job.`,
    `${input.instant ? 'Compare their prices with your instant price and book whichever suits you' : 'Compare their prices and book whichever suits you'}:\n👉 ${input.link}`,
    CUSTOMER_SIGN_OFF,
  ].join('\n\n');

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

/** The job's quote link, as the customer opens it, and its token, or null without a link or a public origin. */
async function quoteLinkOf(
  scope: BusinessScope,
  jobId: string,
  webBaseUrl?: string,
): Promise<{ url: string; token: string } | null> {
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
  return link ? { url: `${origin}${quoteLinkPath(link.token)}`, token: link.token } : null;
}

/** The offers standing on the job now, with each handyman's name and rating. */
async function standingOffersOf(scope: BusinessScope, jobId: string, now: Date) {
  return scope.tx
    .select({
      id: schema.jobOffers.id,
      name: schema.parties.displayName,
      rating: schema.contractorProfiles.rating,
    })
    .from(schema.jobOffers)
    .innerJoin(
      schema.parties,
      and(
        eq(schema.parties.businessId, schema.jobOffers.businessId),
        eq(schema.parties.id, schema.jobOffers.contractorPartyId),
      ),
    )
    .leftJoin(
      schema.contractorProfiles,
      and(
        eq(schema.contractorProfiles.businessId, schema.jobOffers.businessId),
        eq(schema.contractorProfiles.partyId, schema.jobOffers.contractorPartyId),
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

type OfferWords =
  { body: string; closedWindowTemplate?: TemplateRef } | { body: null; why: 'not_current' | 'no_link' };

/**
 * The words of an offer message as things stand, or null when there is nothing to tell: the offer is
 * no longer standing, fewer than two stand at the roundup, or the job has been booked since.
 */
async function offerWords(
  scope: BusinessScope,
  input: { jobId: string; kind: PicksCustomerNoticeKind; subjectId: string },
  job: { stage: string; customerName: string | null; title: string | null },
  now: Date,
  deps: { webBaseUrl?: string; instantPrice?: InstantPriceReader },
): Promise<OfferWords> {
  if (!OPEN_STAGES.includes(job.stage) || (await heldByAHandyman(scope, input.jobId)))
    return { body: null, why: 'not_current' };
  const standing = await standingOffersOf(scope, input.jobId, now);
  const firstName = greetingFirstName(job.customerName);
  const offer = input.kind === 'offer_arrived' ? standing.find((o) => o.id === input.subjectId) : undefined;
  if (input.kind === 'offer_arrived' ? !offer : standing.length < 2)
    return { body: null, why: 'not_current' };
  const link = await quoteLinkOf(scope, input.jobId, deps.webBaseUrl);
  if (!link) return { body: null, why: 'no_link' };
  const instant = (await deps.instantPrice?.(scope, input.jobId)) ?? false;
  if (!offer)
    return { body: offersRoundupWords({ firstName, count: standing.length, instant, link: link.url }) };
  const handyman = greetingFirstName(offer.name) ?? 'One of our handymen';
  return {
    body: offerArrivedWords({
      firstName,
      handyman,
      rating: offer.rating,
      job: jobTopic(job.title),
      instant,
      link: link.url,
    }),
    closedWindowTemplate: {
      id: PRICE_ARRIVED_TEMPLATE,
      variables: { '1': firstName ?? '', '2': handyman, '3': link.token },
    },
  };
}

/** Whether the job's quote sells Handy's instant price (@handy-os/quoting `instantPriceOf`). */
export type InstantPriceReader = (scope: BusinessScope, jobId: string) => Promise<boolean>;

export async function sendPicksCustomerNotice(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; kind: PicksCustomerNoticeKind; subjectId: string },
  deps: Omit<GateDeps, 'providers'> & {
    providers: GateDeps['providers'] | null;
    /** The public site's origin the quote link is under; the business's `app.public_origin` when not given. */
    webBaseUrl?: string;
    /**
     * Whether the job sells Handy's instant price, so an offer is set against it. Without a reader
     * the words name no instant price.
     */
    instantPrice?: InstantPriceReader;
  },
): Promise<PicksCustomerNoticeResult> {
  const { webBaseUrl, instantPrice, ...gateDeps } = deps;
  const key = picksNoticeKey(input);
  const now = deps.now?.() ?? new Date();
  const prepared = await withBusiness(db, context, async (scope) => {
    const [job] = await scope.tx
      .select({
        customerPartyId: schema.jobs.customerPartyId,
        stage: schema.jobs.stage,
        customerName: schema.parties.displayName,
        title: schema.objectives.title,
      })
      .from(schema.jobs)
      .leftJoin(
        schema.parties,
        and(
          eq(schema.parties.businessId, schema.jobs.businessId),
          eq(schema.parties.id, schema.jobs.customerPartyId),
        ),
      )
      .leftJoin(
        schema.objectives,
        and(
          eq(schema.objectives.businessId, schema.jobs.businessId),
          eq(schema.objectives.id, schema.jobs.objectiveId),
        ),
      )
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, input.jobId)));
    if (!job || ENDED.includes(job.stage)) return null;
    const fixedWords = async (): Promise<OfferWords> =>
      input.kind === 'booked_instant' && (await heldByAHandyman(scope, input.jobId))
        ? { body: BOOKED_WITH_A_HANDYMAN_WORDS }
        : { body: PICKS_CUSTOMER_WORDS[input.kind as keyof typeof PICKS_CUSTOMER_WORDS] };
    const words: OfferWords = OFFER_KINDS.has(input.kind)
      ? await offerWords(scope, input, job, now, {
          ...(webBaseUrl ? { webBaseUrl } : {}),
          ...(instantPrice ? { instantPrice } : {}),
        })
      : await fixedWords();
    return {
      customerPartyId: job.customerPartyId,
      words,
      preparedThrough: await customerInputSequence(scope, job.customerPartyId),
    };
  });
  if (!prepared || (prepared.words.body === null && prepared.words.why === 'not_current'))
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
  const { words } = prepared;
  if (words.body === null) {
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
      body: words.body,
      // Once her window has shut, the approved template goes in its place, or the gate refuses it.
      ...(words.closedWindowTemplate ? { closedWindowTemplate: words.closedWindowTemplate } : {}),
      jobId: input.jobId,
      idempotencyKey: key,
    },
    { ...gateDeps, providers: gateDeps.providers },
  );
  if (result.outcome === 'refused' && !QUIET_REFUSALS.has(result.reason)) await hold(result.reason);
  return result;
}
