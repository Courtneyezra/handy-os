import { assessSkuAutoSend } from './sku-auto-send';
import {
  assertQuoteScopeCurrent,
  QUOTE_LINK_RETRY_DELAY_MS,
  QuoteInputPendingError,
  StaleQuoteScopeError,
} from './price-writer';
import { houseRulesOf, SPOKE_RECENTLY_MS, spokeToUs } from './follow-up-record';
import { loadQuoteVersion, type QuoteVersionView } from './quotes';
import { instantPriceOf } from './picks';
import { shownPrice } from './choice-charge';
/**
 * Send the customer the link to a quote that has been approved: the one way a quote reaches her.
 *
 * The WhatsApp words are composed by the desk's model to the founder's framework (26 Nov 2026), not
 * fixed: the caller hands in `compose` (`quoteMessageComposer` in @handy-os/agents), which writes them
 * and checks them against the framework in code. Every delivery takes this path: the lead's own turn
 * when the quote goes on that turn (`deliverQuoteNow`, the quote message is that turn's reply), the
 * queued retry (`quote.send_link`), and the handyman's or Ben's approval through the API. Where the
 * model fails, its words are refused after its retries, or no composer is wired, a short fixed
 * message goes instead (`quoteFallbackWords`: the greeting, the link and the sign-off), never a hold.
 *
 * The words carry a fixed price she can book now, with no visit needed. When it can be done is said as her quote
 * page says it: the earliest start, the page's first day (`instantWhenWords`), never a span of days the
 * job is done within, since the page asks her to pick one. A page with no day to pick that still sells
 * Priority, or today at its price, is said to book that at Priority's price. The body carries the link and no price, and never a handyman's timing. A version that
 * replaces one she was already sent is told as an update (a re-price after she changed the work).
 * Once her 24-hour window has shut, the gate sends the proposed quote-ready template
 * (`quote_ready_picks_v3`, for a quote with an instant price) once it is approved and configured;
 * until then, or for a quote without one, the approved `quote_ready_link` template goes (Meta
 * requires a template there). A landlord paying for a tenant's repair is sent their own template
 * instead (`landlord_repair_price_v1`: the tenant, the home and the days), once it is configured;
 * until then the quote-ready one, naming the home.
 *
 * A customer who texts, or whose number WhatsApp has refused (`notOnWhatsApp`), gets the approved
 * quote-ready words by SMS (`quoteTextWords`), never the composed ones. One with no phone, who wrote
 * by email, or whose web form left no mobile gets the fixed email (`quoteReadyWords`) on the first
 * try, and so does one whose text cannot go because the number is not a mobile. A WhatsApp refusal
 * met while sending takes the same path in the same try; one a delivery report brings later queues
 * the send again (`requeueRefusedQuoteLink`). The link is the quote's own token, the address the customer's page is opened at. A quote at or over
 * the business's call threshold carries one more line, offering a call (the captain's answer D4, the
 * house rules). The origin is supplied by production configuration or
 * the business setting. A failure here does not undo the approval.
 *
 * Nothing is sent for a version nobody approved: the version must be `approved` with its `approved_by`
 * recorded (PRD section 7, non-negotiable 3; WP5), whoever the caller is. Under customer picks that
 * approver is the system (`agent:picks`, `approveForPicks`), with the authorization the database checks. Proved by
 * `price-writer.test.ts` and `agent-quote.test.ts`.
 *
 * A link that has gone moves its job from enquiry or scoping to quoted (`system:quote`), where it
 * stays until she accepts; a job she has already paid for is never moved back. Jobs sent a link
 * before this move existed are moved by the deploy's migrate step (`backfillQuotedStages`).
 */
import {
  exceptionKey,
  QUOTE_CALL_LINE,
  QUOTE_SPOKE_LINE,
  quoteLinkPath,
  quoteLinkSendKeys,
  QUOTE_LINK_PRESSED_SLOTS,
  QUOTE_LINK_SLOTS,
  QUOTE_READY_SMS_BODY,
  QUOTE_READY_TEMPLATE,
  LANDLORD_PRICE_TEMPLATE,
  APPROVED_TEMPLATES,
  greetingFirstName,
  partyActor,
  SIGN_OFF_HOLD_REASON,
  signOffHoldKey,
  systemActor,
  type Actor,
  type JobStage,
  type SendRefusal,
} from '@handy-os/contracts';
import {
  conversationOf,
  CUSTOMER_SIGN_OFF,
  jobTopic,
  notOnWhatsApp,
  sendInSlots,
  sendMessage,
  sendResultOf,
  sendStatusesByKey,
  quoteVersionSendKeys,
  slotKey,
  SMS_SLOT_MAX,
  customerInputSequence,
  resolveApprovedTemplate,
  type Providers,
  type SendResult,
} from '@handy-os/comms';
import {
  approvedKnowledge,
  leadReplyChannel,
  linkNeedsReview,
  repairRecordOf,
  quoteUpdateAsked,
  raiseException,
  resolveException,
  transitionJobStage,
} from '@handy-os/desk';
import { loadPaidCheckout } from '@handy-os/money';
import { CUE_LINES } from '@handy-os/domain';
import { cueKeysOfVersion } from './cue-lines';
import { addressesOfParty, isUkNonMobile, repairLandlordStands } from '@handy-os/identity';
import {
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { and, desc, eq, gt, inArray, isNotNull, isNull } from 'drizzle-orm';
import { queueQuoteFollowUps } from './follow-up-queue';
import { landlordQuoteOf, landlordQuoteWords, tenantDayWords } from './tenant-quote';
import { quoteRecoveriesOf, quoteSendIdentities, quoteSendIdentity } from './quote-send-identity';
import { createQuoteLink, lockJobQuoteLinks, tokenForRecipient } from './quote-links';

const { jobs, quotes } = schema;

/** The customer page is always under a configured public HTTP(S) origin. */
export const quoteLink = (token: string, origin: string): string => {
  const url = new URL(origin);
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new TypeError('A quote link needs a public site origin');
  return `${url.origin}${quoteLinkPath(token)}`;
};

/**
 * The origin the customer's pages are served from: the process's configured one, else the business's
 * `app.public_origin`. Null when neither is a public HTTP(S) origin.
 */
export async function publicSiteOriginOf(scope: BusinessScope, configured?: string): Promise<string | null> {
  const [setting] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, 'app.public_origin')),
    );
  const origin = configured ?? (typeof setting?.value === 'string' ? setting.value : undefined);
  if (!origin) return null;
  try {
    quoteLink('validation', origin);
  } catch {
    return null;
  }
  return origin;
}

/** What the quote-ready message is written from: never a price, never a handyman's timing. */
export interface QuoteMessageFacts {
  firstName: string | null;
  /** The job's short topic ("kitchen tap"), or null when none reads as a title. */
  job: string | null;
  /** The version carries an instant fixed price she can book now. */
  instant: boolean;
  /**
   * With an instant price, when its page can be booked (`InstantPageStart`). Absent where the page's
   * days were not read: the words then name no time for it.
   */
  start?: InstantPageStart;
  link: string;
  /** The house rules' call line (D4), to ride after the link, or null. */
  callLine: string | null;
  /** She has spoken to us on the phone within `SPOKE_RECENTLY_MS`: the message picks up from the call and offers none. */
  spoke?: boolean;
  /** An earlier version of this quote already went to her: this one replaces it. */
  updated: boolean;
  /**
   * What the desk wrote on this turn beside the quote, when the quote goes as the lead's own reply
   * (its promises of the quote taken out): the composer keeps an answer to her question from it, in
   * a line, and drops the rest.
   */
  answer?: string | null;
  /**
   * The business's approved answers in their approved words (`approvedKnowledge` in @handy-os/desk),
   * read where an answer rides: a sentence of them the answer says goes into the message as written,
   * figures and all (the guarantee's "within 12 months", ruling 140).
   */
  approvedWords?: readonly string[];
  /**
   * The one fixed line for a cue the customer stated that their quote page answers (`CUE_LINES` in
   * @handy-os/domain): the composed message says it as written, once. Absent for a customer in the
   * standard version. The short fixed message, the email and the text carry none.
   */
  cueLine?: string;
  /**
   * The last few messages of the chat in the last 24 hours (WhatsApp's window), oldest first, so the message reads
   * as the next one in it. Absent or empty where the chat is not going.
   */
  chat?: QuoteChatLine[];
  /** We have already written to her in that chat: no fresh greeting, no sign-off. */
  greeted?: boolean;
}

/** One message of the chat the quote message follows. Never an attachment or a price. */
export interface QuoteChatLine {
  from: 'customer' | 'handy';
  text: string;
}

/** How many messages of the chat the writer reads, and how much of each. */
const QUOTE_CHAT_LINES = 8;
const QUOTE_CHAT_LINE_CHARS = 400;
const CHAT_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * The chat the quote message follows: her recent messages and ours inside the 24 hours, on WhatsApp,
 * the channel the window governs. The quote's own earlier links are left out, so an update does not
 * quote itself.
 */
export async function recentChat(
  scope: BusinessScope,
  conversationId: string,
  now: Date,
): Promise<{ chat: QuoteChatLine[]; greeted: boolean }> {
  const rows = await scope.tx
    .select({ direction: schema.turns.direction, body: schema.turns.body })
    .from(schema.turns)
    .where(
      and(
        eq(schema.turns.businessId, scope.businessId),
        eq(schema.turns.conversationId, conversationId),
        eq(schema.turns.channel, 'whatsapp'),
        inArray(schema.turns.status, ['received', 'sent', 'delivered']),
        isNull(schema.turns.redactedAt),
        gt(schema.turns.occurredAt, new Date(now.getTime() - CHAT_WINDOW_MS)),
      ),
    )
    .orderBy(desc(schema.turns.occurredAt), desc(schema.turns.id))
    .limit(QUOTE_CHAT_LINES * 2);
  // Greeted counts every message of ours in the window, quote link or not: a link-only earlier
  // message still means she has heard from us, though it stays out of the chat the writer reads.
  const greeted = rows.some((row) => row.direction === 'outbound');
  const chat = rows
    .filter((row) => row.body.trim() && !row.body.includes(quoteLinkPath('')))
    .slice(0, QUOTE_CHAT_LINES)
    .reverse()
    .map((row) => ({
      from: row.direction === 'inbound' ? ('customer' as const) : ('handy' as const),
      text: row.body.trim().slice(0, QUOTE_CHAT_LINE_CHARS),
    }));
  return { chat, greeted };
}

/** Writes the WhatsApp quote message to the framework (`quoteMessageComposer` in @handy-os/agents). */
export type QuoteMessageComposer = (facts: QuoteMessageFacts) => Promise<string>;

/**
 * When an instant price's page can be booked (`instantPageWhen` in @handy-os/orchestration): the first
 * day its calendar offers to pick; with no day to pick, what it still books (`sooner`): Priority, or a
 * part of today at Priority's price; null when it books nothing.
 */
export type InstantPageStart = { day: string } | { day: null; sooner: 'priority' | 'today' } | null;

/** Reads when an instant price's page can be booked for a version (`instantPageWhen` in @handy-os/orchestration). */
export type InstantPageStartReader = (
  scope: BusinessScope,
  jobId: string,
  version: QuoteVersionView,
  now: Date,
) => Promise<InstantPageStart>;

const DAY_WORDS = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});

/** A day in the message's words: "Mon 19 Oct". */
export const pageDayWords = (day: string): string => DAY_WORDS.format(new Date(`${day}T12:00:00Z`));

/** The words for a version whose page has nothing to book online. */
export const NO_DATES_ONLINE = 'no dates online yet';
/** The words for a version whose page has no day to pick but sells Priority. */
export const PRIORITY_ONLY_ONLINE = 'no day to pick yet, Priority only';
/** The words for a version whose page has no day to pick but sells a part of today at Priority's price. */
export const TODAY_ONLY_ONLINE = 'no day to pick yet, today only at the Priority price';

/**
 * When an instant price's job can start, by what its page books: "earliest start Mon 19 Oct";
 * `PRIORITY_ONLY_ONLINE` or `TODAY_ONLY_ONLINE` when it has no day to pick but sells Priority or today;
 * `NO_DATES_ONLINE` when it books nothing. Null where the page's days were not read.
 */
export function instantWhenWords(start: InstantPageStart | undefined): string | null {
  if (start === undefined) return null;
  if (!start) return NO_DATES_ONLINE;
  if (start.day === null) return start.sooner === 'priority' ? PRIORITY_ONLY_ONLINE : TODAY_ONLY_ONLINE;
  return `earliest start ${pageDayWords(start.day)}`;
}

/**
 * The fixed words' line for an instant price: the fixed price, when it can be done in the page's words
 * (`instantWhenWords`), and that no visit is needed. With no day to pick it is booked there at
 * Priority's price, as the page sells it; with nothing to book there, it says to message us, as the
 * page does (apps/web's express/choice.ts).
 */
export function instantPriceLine(when: string | null): string {
  if (when === null) return "It's a *fixed price* you can book now. No visit needed.";
  if (when === NO_DATES_ONLINE)
    return "It's a *fixed price*, no visit needed. We have no dates to show online just now: message us and we will find you one.";
  if (when === PRIORITY_ONLY_ONLINE)
    return "It's a *fixed price*, no visit needed. There's no day to pick just now, but you can book it now with *Priority*, at the Priority price shown on your quote.";
  if (when === TODAY_ONLY_ONLINE)
    return "It's a *fixed price*, no visit needed. There's no other day to pick just now, but you can book it for today, at the Priority price shown on your quote, while that time is free.";
  return `It's a *fixed price* you can book now, ${when}. No visit needed.`;
}

/** The line that invites questions after the link (ruling 264: "Any questions, happy to answer"). */
export const QUOTE_QUESTIONS_LINE = "Any questions, just ask: we're happy to help.";

/**
 * The short fixed quote message (the founder, 26 Nov 2026) for when the model fails or its words are
 * refused after its retries. The call line rides after the link where the house rules say so (D4),
 * and a line inviting questions follows (ruling 264). Mid-chat (`greeted`) it carries on from the
 * conversation as the writer's own checks require: no greeting, no mention of the call, no sign-off,
 * and the first name once inside a sentence.
 */
export function quoteFallbackWords(
  facts: Pick<QuoteMessageFacts, 'firstName' | 'link' | 'callLine' | 'spoke' | 'greeted'>,
): string {
  const link = `👉 See your quote: ${facts.link}`;
  if (facts.greeted)
    return [
      facts.firstName ? `Thanks ${facts.firstName}, your quote is ready.` : 'Thanks, your quote is ready.',
      link,
      ...(facts.callLine ? [facts.callLine] : []),
      QUOTE_QUESTIONS_LINE,
    ].join('\n\n');
  return [
    `Hi ${facts.firstName ?? 'there'} 👋`,
    ...(facts.spoke ? [QUOTE_SPOKE_LINE] : []),
    link,
    ...(facts.callLine ? [facts.callLine] : []),
    QUOTE_QUESTIONS_LINE,
    CUSTOMER_SIGN_OFF,
  ].join('\n\n');
}

/**
 * The quote-ready message as an email-only customer reads it (its bold marks taken out). With an
 * instant price, that price follows the greeting; without one (a guide
 * range, or a quote a handyman priced), only the quote and its link. Never a price, never a
 * handyman's timing.
 */
export function quoteReadyWords(input: {
  firstName: string | null;
  job: string | null;
  instant: boolean;
  /** When the instant price's page can be booked (`QuoteMessageFacts.start`). */
  start?: InstantPageStart;
  link: string;
  callLine: string | null;
  spoke?: boolean;
  /** An earlier version of this quote already went to her: this one replaces it, and the words say so. */
  updated?: boolean;
}): string {
  const state = input.updated ? 'has been updated' : 'is ready';
  return [
    `Hi ${input.firstName ?? 'there'} 👋`,
    ...(input.spoke ? [QUOTE_SPOKE_LINE] : []),
    input.job ? `Your quote for the *${input.job}* ${state}.` : `Your quote ${state}.`,
    ...(input.instant ? [instantPriceLine(instantWhenWords(input.start))] : []),
    `👉 See your quote: ${input.link}`,
    ...(input.callLine ? [input.callLine] : []),
    CUSTOMER_SIGN_OFF,
  ].join('\n\n');
}

/**
 * The quote link as a text: the approved quote-ready words, the instant price's where the quote has
 * one. Fixed copy, because only that may go by SMS to a number that never texted (ruling 34).
 */
export function quoteTextWords(
  facts: Pick<QuoteMessageFacts, 'firstName' | 'job' | 'instant' | 'link'>,
): string {
  const name = facts.firstName ?? 'there';
  // A job named at more length than a slot allows goes unnamed: the words would match no approved copy.
  const job = facts.job && facts.job.length <= SMS_SLOT_MAX ? facts.job : 'your job';
  const slots = facts.instant ? [name, job, facts.link] : [name, facts.link];
  const words = facts.instant ? QUOTE_READY_SMS_BODY : APPROVED_TEMPLATES.quote_ready_link!.body;
  return words.replace(/\{\{(\d+)\}\}/g, (_, slot: string) => slots[Number(slot) - 1]!);
}

/** What a landlord's text calls the job: the home it is at, shortened to fit a slot of approved copy. */
const landlordTextJob = (home: string): string => `the repair at ${home}`.slice(0, SMS_SLOT_MAX);

/** WhatsApp's bold marks, taken out for an email. */
const unmarked = (body: string) => body.replace(/\*([^*\n]+)\*/g, '$1');

export interface DeliverQuoteInput {
  providers: Providers;
  publicSiteOrigin?: string;
  /** When the send is judged. The approval's clock, when the caller has one. */
  now?: Date;
  quoteId: string;
  versionId: string;
  jobId: string;
  /** Writes the WhatsApp words to the framework. Absent, the short fixed message goes. */
  compose?: QuoteMessageComposer;
  /**
   * Reads when an instant price's page can be booked (`instantPageWhen` in @handy-os/orchestration), so
   * the words promise only what the page does. Absent, they name no time.
   */
  pageStart?: InstantPageStartReader;
  /** The lead's own words on the turn the quote goes as its reply (`QuoteMessageFacts.answer`). */
  answer?: string | null;
  /** A person asked for it again, or this retries such a send: earlier refusals are passed over. */
  again?: boolean;
  /** The customer turns this reply answers, which do not count as unread (`hasPendingQuoteInput`). */
  answering?: readonly string[];
  /**
   * Send to this person instead of the job's customer: only the person the desk handed a repair's
   * sign-off to, who is sent the link that is theirs and never the payer's price page.
   */
  toPartyId?: string;
  /**
   * The tag of the rotation the desk's verified replacement made. The send, and each retry of it, goes
   * only while that exact rotation is still the quote's link as it stands. Every replacement has a tag
   * of its own, so neither a later rotation by anyone else nor a later press that re-verifies makes an
   * older attempt adopt a link the desk did not check for it.
   */
  recovery?: string;
}

/** What went, when the link did: the outbound turn, its channel and its words. */
export interface DeliveredQuote {
  turnId: string;
  channel: string;
  body: string;
  /** False when the lead's `answer` is not in the words that went: it still has to reach them. */
  answered: boolean;
}

export { QUOTE_LINK_RETRY_DELAY_MS };

/** The keys one try of a version's link can take: session text, the template, SMS, then email. */
const linkKeys = (versionId: string, slot: number) => {
  const key = slotKey(`quote.link:${versionId}`, slot);
  return { text: key, template: `${key}:template`, sms: `${key}:sms`, email: `${key}:email` };
};

/** The channel her link starts on, and whether an email address or a possible mobile stands behind it. */
export async function quoteSendReach(scope: BusinessScope, customerPartyId: string) {
  const addresses = await addressesOfParty(scope, customerPartyId);
  const phone = addresses.find((a) => a.kind === 'phone_e164');
  const email = addresses.some((a) => a.kind === 'email');
  const [wrote] = addresses.length
    ? await scope.tx
        .select({ channel: schema.turns.channel })
        .from(schema.turns)
        .where(
          and(
            eq(schema.turns.businessId, scope.businessId),
            eq(schema.turns.direction, 'inbound'),
            inArray(
              schema.turns.partyIdentifierId,
              addresses.map((a) => a.identifierId),
            ),
          ),
        )
        .orderBy(desc(schema.turns.occurredAt))
        .limit(1)
    : [];
  // Where she last wrote decides, as for the lead's reply; one who never wrote starts on WhatsApp.
  const replies = wrote
    ? leadReplyChannel(wrote.channel, {
        channels: addresses.map((a) => ({
          kind: a.kind === 'email' ? 'email' : 'form',
          address: a.value,
          lastInboundAt: null,
        })),
      })
    : 'whatsapp';
  const refused = !!phone && (await notOnWhatsApp(scope, phone.identifierId));
  const channel =
    email && (!phone || replies === 'email') ? 'email' : refused || replies === 'sms' ? 'sms' : 'whatsapp';
  return { channel, email, mobile: !!phone && !isUkNonMobile(phone.value) } as const;
}

/**
 * Send the customer the link to an approved version now, and queue its retry (`quote.send_link`),
 * so a link that does not go now is tried again until it has. True when the link was sent, or had
 * already been sent for this version.
 */
export async function deliverApprovedQuote(
  db: Database,
  context: BusinessContext,
  input: DeliverQuoteInput,
): Promise<boolean> {
  return (await deliverQuoteNow(db, context, input)).outcome === 'sent';
}

/**
 * `deliverApprovedQuote`, with what went: the lead's turn sends the quote as its own reply this way
 * (the founder, 26 Nov 2026), so it knows the outbound turn its nudges start from.
 */
export async function deliverQuoteNow(
  db: Database,
  context: BusinessContext,
  input: DeliverQuoteInput,
): Promise<{ outcome: QuoteLinkOutcome; sent: DeliveredQuote | null; refusal: SendRefusal | null }> {
  const now = input.now ?? new Date();
  try {
    await withBusiness(db, context, (scope) =>
      enqueueJob(
        scope,
        {
          type: 'quote.send_link',
          payload: { jobId: input.jobId, quoteId: input.quoteId, versionId: input.versionId },
          dedupeKey: `quote.send_link:${input.versionId}`,
          runAt: new Date(now.getTime() + QUOTE_LINK_RETRY_DELAY_MS),
        },
        now,
      ),
    );
  } catch {
    // The database is away: the send below cannot be recorded either, and says so.
  }
  const delivered: Attempted = { sent: null, refusal: null };
  const outcome = await deliverQuoteLink(db, context, input, 1, delivered).catch(() => 'retry' as const);
  // The link has gone whatever happens here: the queued retry above puts them on the clock again.
  if (outcome === 'sent') await queueFollowUpsFromLink(db, context, input).catch(() => null);
  return {
    outcome,
    sent: outcome === 'sent' ? delivered.sent : null,
    refusal: outcome === 'sent' ? null : delivered.refusal,
  };
}

/**
 * A delivery report refused a quote link's WhatsApp after it counted as sent, and nothing carried it:
 * queue the send again, which now goes by SMS or email. Once per refused message, however often the
 * provider reports it; any other failure is left to the card the gate raised.
 */
export async function requeueRefusedQuoteLink(
  scope: BusinessScope,
  input: { turnId: string; idempotencyKey: string | null; at: Date },
): Promise<boolean> {
  const versionId = /^quote\.link:([0-9a-f-]{36})(?::|$)/.exec(input.idempotencyKey ?? '')?.[1];
  if (!versionId) return false;
  const [failure] = await scope.tx
    .select({ payload: schema.events.payload })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.subjectTable, 'turns'),
        eq(schema.events.subjectId, input.turnId),
        eq(schema.events.type, 'turn.send_failed'),
      ),
    )
    .orderBy(desc(schema.events.seq))
    .limit(1);
  if ((failure?.payload as { whatsappFailure?: string } | undefined)?.whatsappFailure !== 'not_on_whatsapp')
    return false;
  const version = await loadQuoteVersion(scope, versionId);
  if (!version || version.status !== 'approved') return false;
  // A try that went, or may yet (the gate's own SMS or email still with its provider), is not repeated.
  const tries = await sendStatusesByKey(
    scope,
    quoteLinkSendKeys(await quoteSendIdentity(scope, version.quoteId, versionId)),
  );
  if ([...tries.values()].some((status) => status !== 'failed')) return false;
  await enqueueJob(
    scope,
    {
      type: 'quote.send_link',
      payload: { jobId: version.jobId, quoteId: version.quoteId, versionId },
      dedupeKey: `quote.send_link:${versionId}:refused:${input.turnId}`,
      runAt: input.at,
    },
    input.at,
  );
  return true;
}

/**
 * The queued retry of a version's link (`quote.send_link`). `retry` means it has not gone and
 * should be tried again later; `exhausted` that every keyed try failed; `unread` that something the
 * customer sent has to be read first, or a question about changing the quote is open, for which a
 * later try is queued here. Throws for a database that could not be reached, so the queue tries again.
 */
export async function retryApprovedQuoteLink(
  db: Database,
  context: BusinessContext,
  input: DeliverQuoteInput,
): Promise<QuoteLinkOutcome> {
  return retryQuoteLink(db, context, input);
}

/**
 * A person asks again for a link that has not gone: a fresh try, whatever refused the earlier ones,
 * with its own queued retry where the try fails.
 */
export async function sendQuoteLinkAgain(
  db: Database,
  context: BusinessContext,
  input: DeliverQuoteInput,
): Promise<{ outcome: QuoteLinkOutcome; refusal: SendRefusal | null }> {
  const now = input.now ?? new Date();
  const delivered: Attempted = { sent: null, refusal: null };
  const outcome = await retryQuoteLink(db, context, { ...input, again: true }, delivered);
  if (outcome === 'retry')
    await withBusiness(db, context, (scope) =>
      enqueueJob(
        scope,
        {
          type: 'quote.send_link',
          payload: {
            jobId: input.jobId,
            quoteId: input.quoteId,
            versionId: input.versionId,
            again: true,
            ...(input.toPartyId ? { toPartyId: input.toPartyId } : {}),
            ...(input.recovery ? { recovery: input.recovery } : {}),
          },
          dedupeKey: `quote.send_link:${input.versionId}:again:${now.toISOString()}`,
          runAt: new Date(now.getTime() + QUOTE_LINK_RETRY_DELAY_MS),
        },
        now,
      ),
    );
  return { outcome, refusal: outcome === 'sent' ? null : delivered.refusal };
}

async function retryQuoteLink(
  db: Database,
  context: BusinessContext,
  input: DeliverQuoteInput,
  delivered?: Attempted,
): Promise<QuoteLinkOutcome> {
  const slots = input.again ? QUOTE_LINK_PRESSED_SLOTS : QUOTE_LINK_SLOTS;
  const outcome = await deliverQuoteLink(db, context, input, slots, delivered);
  if (outcome === 'sent') await queueFollowUpsFromLink(db, context, input);
  if (outcome === 'unread') await queueAfterReading(db, context, input);
  return outcome;
}

/** The longest a send that waits on an unread message is left before it is looked at again. */
export const QUOTE_LINK_UNREAD_MAX_DELAY_MS = 60 * 60_000;

/**
 * Not a queue attempt: a message can wait on a person for days, and the send must outlast the
 * queue's attempts. The delay grows with the wait. A job that has closed is not asked again.
 */
async function queueAfterReading(
  db: Database,
  context: BusinessContext,
  input: DeliverQuoteInput,
): Promise<void> {
  const now = input.now ?? new Date();
  await withBusiness(db, context, async (scope) => {
    const [job] = await scope.tx
      .select({ closedAt: jobs.closedAt })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
    const version = await loadQuoteVersion(scope, input.versionId);
    if (!job || job.closedAt || !version?.approvedAt) return;
    const waited = now.getTime() - new Date(version.approvedAt).getTime();
    const runAt = new Date(
      now.getTime() +
        Math.min(QUOTE_LINK_UNREAD_MAX_DELAY_MS, Math.max(QUOTE_LINK_RETRY_DELAY_MS, waited / 4)),
    );
    await enqueueJob(
      scope,
      {
        type: 'quote.send_link',
        payload: {
          jobId: input.jobId,
          quoteId: input.quoteId,
          versionId: input.versionId,
          // A person's press keeps trying past recorded refusals, however long it waits to be read.
          ...(input.again ? { again: true as const } : {}),
          // The retry goes to the same recipient: a sign-off holder is not the payer.
          ...(input.toPartyId ? { toPartyId: input.toPartyId } : {}),
          ...(input.recovery ? { recovery: input.recovery } : {}),
        },
        dedupeKey: `quote.send_link:${input.versionId}:unread:${input.again ? 'again:' : ''}${input.toPartyId ? `${input.toPartyId}:` : ''}${runAt.toISOString()}`,
        runAt,
      },
      now,
    );
  });
}

/** The follow-ups of a link that has gone, timed from the message that carried it. */
async function queueFollowUpsFromLink(
  db: Database,
  context: BusinessContext,
  input: DeliverQuoteInput,
): Promise<void> {
  await withBusiness(db, context, async (scope) => {
    for (const key of quoteLinkSendKeys(await quoteSendIdentity(scope, input.quoteId, input.versionId))) {
      const result = await sendResultOf(scope, key);
      if (result?.outcome !== 'sent') continue;
      await queueQuoteFollowUps(
        scope,
        { jobId: input.jobId, versionId: input.versionId, anchorTurnId: result.turnId },
        input.now ?? new Date(),
      );
      return;
    }
  });
}

export type QuoteLinkOutcome = 'sent' | 'not_sendable' | 'unread' | 'refused' | 'retry' | 'exhausted';

/** What a try leaves behind: the message that went, or the reason the gate last refused one. */
interface Attempted {
  sent: DeliveredQuote | null;
  refusal: SendRefusal | null;
}

async function deliverQuoteLink(
  db: Database,
  context: BusinessContext,
  input: DeliverQuoteInput,
  slots: number,
  delivered?: Attempted,
): Promise<QuoteLinkOutcome> {
  const outcome = await tryQuoteLink(db, context, input, slots, delivered);
  // The price has gone: Ben's card for a customer still waiting for it (`quote_wait`) has nothing
  // left to say, nor have the unsent-message cards of the tries that failed before this one went.
  // Never raised, there is nothing to close; like the delivery, a failure undoes nothing.
  if (outcome === 'sent')
    await withBusiness(db, context, async (scope) => {
      const keys = [exceptionKey.quoteWait(input.jobId)];
      for (const key of quoteLinkSendKeys(await quoteSendIdentity(scope, input.quoteId, input.versionId))) {
        const result = await sendResultOf(scope, key);
        if (result?.outcome === 'failed') keys.push(exceptionKey.messageUnsent(result.turnId));
      }
      for (const key of keys)
        await resolveException(scope, {
          key,
          resolution: 'cleared',
          by: systemActor('quote'),
          ...(input.now ? { at: input.now } : {}),
        });
    }).catch(() => null);
  // The message has gone whatever the move does. A link that went on its first try has this
  // version's queued send behind it, which answers `sent` for a link already gone and moves the job
  // again; a link that went on any later try has nothing behind it, and a failed move there waits
  // for the next deploy's backfill (`backfillQuotedStages`).
  if (outcome === 'sent')
    await withBusiness(db, context, (scope) =>
      moveToQuoted(scope, {
        jobId: input.jobId,
        versionId: input.versionId,
        by: systemActor('quote'),
        ...(input.now ? { at: input.now } : {}),
      }),
    ).catch(() => null);
  return outcome;
}

/** The stages a job is at before its quote has gone. */
const BEFORE_QUOTED: readonly JobStage[] = ['enquiry', 'scoping', 'chat_scoping'];

/**
 * Move a job whose quote has gone to quoted. Only from a stage before it: the machine also lets an
 * accepted job go back to quoted, and a queued send can run after she paid. A closed job stays.
 */
async function moveToQuoted(
  scope: BusinessScope,
  input: { jobId: string; versionId: string; by: Actor; at?: Date },
): Promise<boolean> {
  // Locked before it is read, so a payment moving the job on cannot land between this read and the move.
  const [job] = await scope.tx
    .select({ stage: jobs.stage, closedAt: jobs.closedAt })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)))
    .for('no key update');
  if (!job || job.closedAt || !BEFORE_QUOTED.includes(job.stage)) return false;
  const { moved } = await transitionJobStage(scope, {
    jobId: input.jobId,
    to: 'quoted',
    by: input.by,
    evidence: `quote_version:${input.versionId}`,
    ...(input.at ? { at: input.at } : {}),
  });
  return moved;
}

/**
 * Move every job whose quote went before a sent link moved it, and still waits at enquiry or scoping,
 * to quoted. The deploy's migrate step runs it for each business; a second run moves nothing.
 */
export async function backfillQuotedStages(scope: BusinessScope): Promise<void> {
  const waiting = await scope.tx
    .select({ jobId: jobs.id, quoteId: schema.quotes.id })
    .from(jobs)
    .innerJoin(
      schema.quotes,
      and(eq(schema.quotes.businessId, jobs.businessId), eq(schema.quotes.jobId, jobs.id)),
    )
    .where(
      and(eq(jobs.businessId, scope.businessId), inArray(jobs.stage, BEFORE_QUOTED), isNull(jobs.closedAt)),
    );
  for (const { jobId, quoteId } of waiting) {
    const sent = await lastSentQuote(scope, quoteId);
    if (sent)
      await moveToQuoted(scope, { jobId, versionId: sent.id, by: systemActor('quoted-stage-backfill') });
  }
}

/** Ben's card for a tenant's repair price whose home is no longer the payer's, sent or not. */
export async function raiseRepairHomeGone(
  scope: BusinessScope,
  version: Pick<QuoteVersionView, 'id' | 'jobId' | 'createdAt'>,
  at?: Date,
): Promise<void> {
  await raiseException(scope, {
    key: exceptionKey.quoteNotSent(version.id),
    kind: 'held',
    reason: 'quote_not_sent',
    jobId: version.jobId,
    context: { unsentQuote: { versionId: version.id, draftedAt: version.createdAt.toISOString() } },
    by: systemActor('quote'),
    ...(at ? { at } : {}),
  });
}

/** Whether the replacement this press verified is still the latest rotation of the quote's link. */
async function recoveryIsCurrent(
  scope: BusinessScope,
  input: Pick<DeliverQuoteInput, 'jobId' | 'quoteId' | 'recovery'>,
): Promise<boolean> {
  return (await quoteRecoveriesOf(scope, input.jobId, input.quoteId))[0] === input.recovery;
}

async function tryQuoteLink(
  db: Database,
  context: BusinessContext,
  input: DeliverQuoteInput,
  slots: number,
  delivered?: Attempted,
): Promise<QuoteLinkOutcome> {
  // Send keys are named after the replacement once the link was replaced, so only its own delivery answers sent.
  const already = await withBusiness(db, context, async (scope) => {
    // The links are held for the checks below, so the tag, the generation read for the send keys and
    // the accepted send they look up belong to one rotation: none can commit between them.
    if (input.recovery) await lockJobQuoteLinks(scope, input.jobId);
    // A press's send is for the replacement it verified: once another rotation has replaced that, it
    // is not sent, and no earlier delivery stands in for it.
    if (input.recovery && !(await recoveryIsCurrent(scope, input))) return 'superseded' as const;
    const [job] = await scope.tx
      .select({ customerPartyId: jobs.customerPartyId })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
    return !!job && (await quoteLinkSentTo(scope, input.versionId, input.toPartyId ?? job.customerPartyId))
      ? ('sent' as const)
      : null;
  });
  if (already === 'superseded') return 'not_sendable';
  if (already === 'sent') return 'sent';
  const prepared = await withBusiness(db, context, async (scope) => {
    // The repair record, then the links, before any read here takes the job: checkout and the desk
    // take them in that order, so a send overlapping either cannot hold the job and wait. Every send
    // reads the link's holder below, so the order is not only a recovery's.
    await lockJobQuoteLinks(scope, input.jobId);
    const [job] = await scope.tx
      .select({ customerPartyId: jobs.customerPartyId, tenantPartyId: jobs.tenantPartyId })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
    if (!job) return null;
    const recipientId = input.toPartyId ?? job.customerPartyId;
    // Anyone but the payer must be the person the repair's sign-off was handed to.
    if (
      recipientId !== job.customerPartyId &&
      (await repairRecordOf(scope, input.jobId))?.signOffPartyId !== recipientId
    )
      return null;
    // A tenant's emergency booked before its price went has nothing left for the landlord to approve.
    if (job.tenantPartyId && (await loadPaidCheckout(scope, input.jobId))?.quoteVersionId === input.versionId)
      return null;
    const version = await loadQuoteVersion(scope, input.versionId);
    if (
      !version ||
      version.jobId !== input.jobId ||
      version.quoteId !== input.quoteId ||
      version.status !== 'approved' ||
      !version.approvedBy
    )
      return null;
    try {
      await assertQuoteScopeCurrent(scope, version, { answering: input.answering });
    } catch (error) {
      if (error instanceof QuoteInputPendingError) return 'unread' as const;
      if (error instanceof StaleQuoteScopeError) return null;
      throw error;
    }
    // A call can ask for a change to a price that has not gone: the old one waits while the question
    // about it is open. A desk turn answering them has settled the question itself.
    if (
      !input.answering?.length &&
      (await quoteUpdateAsked(scope, input.jobId, new Date(version.approvedAt!)))
    )
      return 'unread' as const;
    if (
      version.approvedBy === 'agent:sku-auto-send' &&
      !(await assessSkuAutoSend(scope, version, false)).eligible
    )
      return null;
    // The home on a tenant's repair may no longer be the payer's: Ben's, with nothing sent.
    // A verified holder who took the sign-off over is the home's holder now: the payer's tenancy no
    // longer standing is why they hold it, and not a reason to send nothing.
    if (recipientId === job.customerPartyId && !(await repairLandlordStands(scope, input.jobId))) {
      await raiseRepairHomeGone(scope, version, input.now);
      return null;
    }
    // A tenant's repair waits for the days they are in: the landlord is told them with the price,
    // and the page offers no other.
    const landlord = await landlordQuoteOf(scope, input.jobId);
    if (landlord && !landlord.days.length) {
      // Only an emergency within the landlord's limit is booked without waiting: the booker judges.
      const at = input.now ?? new Date();
      await enqueueJob(
        scope,
        {
          type: 'landlord_plan.auto_book',
          payload: { jobId: input.jobId, versionId: input.versionId },
          dedupeKey: `landlord_plan.auto_book:${input.versionId}:awaiting_days`,
          runAt: at,
        },
        at,
      );
      return null;
    }
    // Validated before creating a durable quote token.
    const origin = await publicSiteOriginOf(scope, input.publicSiteOrigin);
    if (!origin) return null;
    const [customer] = await scope.tx
      .select({ name: schema.parties.displayName })
      .from(schema.parties)
      .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, recipientId)));
    const [objective] = await scope.tx
      .select({ title: schema.objectives.title })
      .from(jobs)
      .innerJoin(
        schema.objectives,
        and(eq(schema.objectives.businessId, jobs.businessId), eq(schema.objectives.id, jobs.objectiveId)),
      )
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
    // Read once before and once after the token: the rows are read in turn (read committed), so a
    // rotation between them shows as two identities and the attempt is dropped, never keyed to a
    // generation its token does not belong to.
    const identityBefore = await quoteSendIdentity(scope, input.quoteId, input.versionId);
    if (input.recovery && !(await recoveryIsCurrent(scope, input))) return null;
    const link = await createQuoteLink(scope, {
      quoteId: input.quoteId,
      by: systemActor('quote'),
    });
    // No link this recipient may be given (it is held for review, or another's): nothing goes.
    const recipientToken =
      recipientId === job.customerPartyId
        ? link.payerToken
        : await tokenForRecipient(scope, input.jobId, link.token, recipientId);
    if ((await quoteSendIdentity(scope, input.quoteId, input.versionId)) !== identityBefore) return null;
    if (!recipientToken) {
      // Held for review: the desk gets the card that verifies the job and replaces the link.
      if (await linkNeedsReview(scope, input.jobId))
        await raiseException(scope, {
          kind: 'held',
          reason: SIGN_OFF_HOLD_REASON,
          key: signOffHoldKey(input.jobId),
          jobId: input.jobId,
          context: {},
          by: systemActor('quote'),
        });
      return null;
    }
    const rules = await houseRulesOf(scope);
    const spoke = await spokeToUs(scope, recipientId);
    const spokeRecently =
      spoke &&
      (await spokeToUs(scope, recipientId, {
        since: new Date((input.now ?? new Date()).getTime() - SPOKE_RECENTLY_MS),
      }));
    const instant = (await instantPriceOf(scope, input.jobId)).instant;
    const topic = jobTopic(objective?.title);
    const landlordTemplate = landlord?.home
      ? {
          id: LANDLORD_PRICE_TEMPLATE,
          variables: {
            '1': greetingFirstName(customer?.name ?? '') ?? '',
            '2': landlord.home,
            '3': topic ?? '',
            '4': tenantDayWords(landlord.days),
            '5': recipientToken,
          },
        }
      : null;
    // The gate sends nothing automated into a conversation a person has taken over. A quote Ben
    // made by hand is his to send there, as his own message.
    const conversation = await conversationOf(scope, recipientId);
    const bens =
      (version.pricing as { manualRequestKey?: string }).manualRequestKey &&
      conversation &&
      (conversation.control === 'human' || conversation.humanHoldsThread)
        ? (version.createdBy as Actor)
        : null;
    return {
      landlord,
      bens,
      // Asked here because the gate takes one template for a shut window: where Meta has not approved
      // the landlord's own, the quote-ready one still names the home, which `quote_ready_link` would not.
      landlordTemplate:
        landlordTemplate && (await resolveApprovedTemplate(scope, landlordTemplate, recipientId))
          ? landlordTemplate
          : null,
      // Someone who has spoken to us has had their call, so none is offered; the message picks up
      // from it only while it is recent, since weeks later "good to speak with you" reads as a mistake.
      spoke: spokeRecently,
      callLine:
        !spoke &&
        rules.quoteCallLine &&
        (await shownPrice(scope, version)).totalPence >= rules.callThresholdPence,
      customerPartyId: recipientId,
      // The generation read before the token, and read again after it with the same answer.
      identity: identityBefore,
      token: recipientToken,
      origin,
      name: customer?.name ?? '',
      job: topic,
      instant,
      start:
        instant && input.pageStart
          ? await input.pageStart(scope, input.jobId, version, input.now ?? new Date())
          : undefined,
      // A version that replaces one she was already sent (a re-price after she changed the work, a
      // reissue) is told as an update, on the same link.
      updated: (await lastSentQuote(scope, input.quoteId)) !== null,
      approvedWords: input.answer?.trim()
        ? (await approvedKnowledge(scope, input.now ?? new Date())).map((entry) => entry.words)
        : [],
      cueLine: await cueLineOfVersion(scope, version),
      preparedThrough: await customerInputSequence(scope, recipientId),
      chat: conversation
        ? await recentChat(scope, conversation.conversationId, input.now ?? new Date())
        : { chat: [], greeted: false },
      reach: await quoteSendReach(scope, recipientId),
    };
  });
  if (!prepared) return 'not_sendable';
  if (prepared === 'unread') return 'unread';
  // A try still with its provider may yet reach her: another, on a channel under its own key, waits.
  // Asked only of a version that can still be sent, so the retry of one that cannot finishes.
  const sendIdentity = prepared.identity;
  const tries = await withBusiness(db, context, (scope) =>
    sendStatusesByKey(scope, quoteLinkSendKeys(sendIdentity)),
  );
  if ([...tries.values()].some((status) => status === 'pending' || status === 'unknown')) return 'retry';

  // The offer of a call rides after the link where the house rules say so (D4).
  const link = quoteLink(prepared.token, prepared.origin);
  const firstName = greetingFirstName(prepared.name);
  const facts: QuoteMessageFacts = {
    firstName,
    job: prepared.job,
    instant: prepared.instant,
    ...(prepared.start !== undefined ? { start: prepared.start } : {}),
    link,
    callLine: prepared.callLine ? QUOTE_CALL_LINE : null,
    ...(prepared.spoke ? { spoke: true } : {}),
    updated: prepared.updated,
    answer: input.answer ?? null,
    ...(prepared.approvedWords.length ? { approvedWords: prepared.approvedWords } : {}),
    ...(prepared.cueLine ? { cueLine: prepared.cueLine } : {}),
    chat: prepared.chat.chat,
    greeted: prepared.chat.greeted,
  };
  // The WhatsApp words, composed to the framework; the short fixed message where the composer fails
  // or is not wired. Whatever it wrote, a message without the link exactly as given never goes.
  const { reach, landlord, bens } = prepared;
  const landlordWords = landlord && landlordQuoteWords({ firstName, job: prepared.job, ...landlord, link });
  // Sent as Ben's own, it says what his card showed him: no start day, no call line, nothing composed.
  // A text is the approved quote-ready words whoever sends it: the gate texts no others.
  const bensWords = bens ? quoteReadyWords({ ...facts, start: undefined, callLine: null }) : null;
  const fallback = landlordWords ?? bensWords ?? quoteFallbackWords(facts);
  const composed =
    !landlord && !bens && input.compose && reach.channel === 'whatsapp'
      ? await input.compose(facts).catch(() => fallback)
      : fallback;
  const body = composed.includes(link) ? composed : fallback;
  // The email and the text stay fixed words.
  const emailBody = unmarked(landlordWords ?? bensWords ?? quoteReadyWords(facts));
  // A landlord may let several homes, so the fixed words name this one where they name the job.
  const about = landlord ? landlordTextJob(landlord.home) : prepared.job;
  const textBody = quoteTextWords(landlord ? { ...facts, job: about, instant: true } : facts);
  // Outside the window: a landlord's own template where it is configured; otherwise, with an instant
  // price or for a landlord, the quote-ready template, once approved and configured.
  const closedWindowTemplate =
    prepared.landlordTemplate ??
    (prepared.instant || landlord
      ? {
          id: QUOTE_READY_TEMPLATE,
          variables: { '1': firstName ?? '', '2': about ?? '', '3': prepared.token },
        }
      : undefined);
  const deps = {
    providers: input.providers,
    ...(input.now ? { now: () => input.now as Date } : {}),
    assertCurrent: async (scope: BusinessScope) => {
      // The gate reads the repair record and links of the message's job; they come before the job
      // row this check takes, the one order every writer of them uses.
      await lockJobQuoteLinks(scope, input.jobId);
      const version = await loadQuoteVersion(scope, input.versionId);
      if (!version || version.status !== 'approved') throw new StaleQuoteScopeError(input.versionId);
      // A link replaced since it was prepared is not the one this send is keyed to.
      if ((await quoteSendIdentity(scope, input.quoteId, input.versionId)) !== prepared.identity)
        throw new StaleQuoteScopeError(input.versionId);
      await assertQuoteScopeCurrent(scope, version, { answering: input.answering });
      if (
        version.approvedBy === 'agent:sku-auto-send' &&
        !(await assessSkuAutoSend(scope, version, false)).eligible
      )
        throw new StaleQuoteScopeError(input.versionId);
    },
  };
  const from = bens
    ? ({ sender: 'desk.human_reply', approver: bens } as const)
    : ({ sender: 'system.quote', approver: systemActor('quote') } as const);
  const base = {
    ...from,
    preparedThrough: prepared.preparedThrough,
    toPartyId: prepared.customerPartyId,
    body,
    jobId: input.jobId,
    quoteVersionId: input.versionId,
  };
  // One try: on WhatsApp, session text (or the proposed template, approved, where the window is
  // shut), then the approved quote-ready template where it is shut, then email. By SMS where she
  // texts or WhatsApp has refused her number, and by email where no mobile can take it.
  const went = (result: SendResult, words: string): SendResult => {
    if (result.outcome === 'sent' && delivered)
      delivered.sent = {
        turnId: result.turnId,
        channel: result.channel,
        body: result.duplicate ? result.body : words,
        answered: !input.answer || (!result.duplicate && words === body && body !== fallback),
      };
    return result;
  };
  const byEmail = async (slot: number): Promise<[SendResult, string]> => [
    await sendMessage(
      db,
      context,
      {
        ...base,
        body: emailBody,
        channel: 'email',
        subject: 'Your quote',
        idempotencyKey: linkKeys(sendIdentity, slot).email,
      },
      deps,
    ),
    emailBody,
  ];
  const bySms = async (slot: number): Promise<[SendResult, string]> => {
    if (!reach.mobile && reach.email) return byEmail(slot);
    const result = await sendMessage(
      db,
      context,
      { ...base, body: textBody, channel: 'sms', idempotencyKey: linkKeys(sendIdentity, slot).sms },
      deps,
    );
    // The text itself cannot go; any other refusal bars the email as well.
    const cannotText =
      (result.outcome === 'refused' &&
        (result.reason === 'not_permitted' || result.reason === 'no_sender_identity')) ||
      (result.outcome === 'failed' && result.attempts.some((a) => a.notMobile));
    return cannotText && reach.email ? byEmail(slot) : [result, textBody];
  };
  const byWhatsApp = async (slot: number): Promise<[SendResult, string]> => {
    const keys = linkKeys(sendIdentity, slot);
    const first = await sendMessage(
      db,
      context,
      {
        ...base,
        ...(closedWindowTemplate && !bens ? { closedWindowTemplate } : {}),
        idempotencyKey: keys.text,
      },
      deps,
    );
    if (first.outcome !== 'refused' || first.reason !== 'window_shut') return [first, body];
    // The gate gives a person's message no template of its own for a shut window, and
    // `quote_ready_link` does not name the home: Ben's send to a landlord names theirs here.
    const landlords =
      bens &&
      landlord &&
      closedWindowTemplate &&
      (await withBusiness(db, context, (scope) =>
        resolveApprovedTemplate(scope, closedWindowTemplate, prepared.customerPartyId),
      ))
        ? closedWindowTemplate
        : null;
    const approved = await sendMessage(
      db,
      context,
      {
        ...base,
        template: landlords ?? {
          id: 'quote_ready_link',
          variables: { '1': greetingFirstName(prepared.name) ?? 'there', '2': link },
        },
        idempotencyKey: keys.template,
      },
      deps,
    );
    if (approved.outcome !== 'refused' || approved.reason !== 'window_shut') return [approved, body];
    return byEmail(slot);
  };
  const tryOnce = async (slot: number): Promise<[SendResult, string]> => {
    if (reach.channel === 'email') return byEmail(slot);
    if (reach.channel === 'sms') return bySms(slot);
    const [result, words] = await byWhatsApp(slot);
    if (result.outcome !== 'failed' || result.whatsappFailure !== 'not_on_whatsapp') return [result, words];
    // The gate's own SMS in WhatsApp's place already found no mobile: asking again changes nothing.
    return result.attempts.some((a) => a.notMobile) && reach.email ? byEmail(slot) : bySms(slot);
  };
  const attempt = async (slot: number): Promise<SendResult> => {
    const result = went(...(await tryOnce(slot)));
    if (result.outcome === 'refused' && delivered) delivered.refusal = result.reason;
    return result;
  };
  try {
    return await sendInSlots(slots, attempt, { pastRefusals: input.again });
  } catch (error) {
    if (error instanceof QuoteInputPendingError) return 'unread';
    // The version stopped standing while it was being sent: there is nothing left to send.
    if (error instanceof StaleQuoteScopeError) return 'not_sendable';
    throw error;
  }
}

/**
 * The desk answered the customer (`anchorTurnId`) while their quote link was out: the follow-ups are
 * timed again from that answer. Nothing where the job has no approved version whose link has gone.
 */
export async function requeueQuoteFollowUps(
  scope: BusinessScope,
  input: { jobId: string; anchorTurnId: string },
  now: Date,
): Promise<void> {
  const [standing] = await scope.tx
    .select({ id: schema.quoteVersions.id })
    .from(schema.quoteVersions)
    .innerJoin(
      schema.quotes,
      and(
        eq(schema.quotes.businessId, schema.quoteVersions.businessId),
        eq(schema.quotes.id, schema.quoteVersions.quoteId),
      ),
    )
    .where(
      and(
        eq(schema.quoteVersions.businessId, scope.businessId),
        eq(schema.quotes.jobId, input.jobId),
        eq(schema.quoteVersions.status, 'approved'),
        isNotNull(schema.quoteVersions.approvedBy),
      ),
    )
    .orderBy(desc(schema.quoteVersions.versionNo))
    .limit(1);
  if (!standing || !(await quoteLinkWasSent(scope, standing.id))) return;
  await queueQuoteFollowUps(scope, { ...input, versionId: standing.id }, now);
}

/** The approved version a verified job's replacement link is sent for: the one not yet sent, else the last sent. */
export async function verifiedResendTarget(
  scope: BusinessScope,
  jobId: string,
): Promise<{ quoteId: string; versionId: string } | null> {
  const unsent = await unsentApprovedVersion(scope, jobId);
  if (unsent) return unsent;
  const [quote] = await scope.tx
    .select({ id: quotes.id })
    .from(quotes)
    .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.jobId, jobId)));
  const sent = quote ? await lastSentQuote(scope, quote.id) : null;
  return sent ? { quoteId: sent.quoteId, versionId: sent.id } : null;
}

/**
 * Whether the link as it stands now went to this person: a send of the current credential's own keys
 * whose message was addressed to them. A send to another holder is not theirs.
 */
export async function quoteLinkSentTo(
  scope: BusinessScope,
  versionId: string,
  partyId: string,
): Promise<boolean> {
  const identity = (await quoteSendIdentities(scope, [versionId])).get(versionId)!;
  for (const key of quoteLinkSendKeys(identity)) {
    const sent = await sendResultOf(scope, key);
    if (sent?.outcome !== 'sent') continue;
    const [turn] = await scope.tx
      .select({ to: schema.conversations.partyId })
      .from(schema.turns)
      .innerJoin(
        schema.conversations,
        and(
          eq(schema.conversations.businessId, schema.turns.businessId),
          eq(schema.conversations.id, schema.turns.conversationId),
        ),
      )
      .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, sent.turnId)));
    if (turn?.to === partyId) return true;
  }
  return false;
}

/** Delivery truth for the current quote version, read through the outbound gate's own record. */
export async function quoteLinkWasSent(scope: BusinessScope, versionId: string): Promise<boolean> {
  return (await quoteLinksWereSent(scope, [versionId])).has(versionId);
}

export async function quoteLinksWereSent(
  scope: BusinessScope,
  versionIds: readonly string[],
): Promise<Set<string>> {
  const identities = await quoteSendIdentities(scope, versionIds);
  const statuses = await sendStatusesByKey(scope, [...identities.values()].flatMap(quoteLinkSendKeys));
  return new Set(
    versionIds.filter((id) =>
      quoteLinkSendKeys(identities.get(id)!).some((key) => {
        const status = statuses.get(key);
        return status === 'sent' || status === 'delivered';
      }),
    ),
  );
}

/**
 * Whether this version's price ever went to the customer, by any link it has had. A caller asking
 * whether the customer has ever been given a price (a wait, a routing choice, desk history) wants this;
 * one asking whether the link as it stands now has gone wants `quoteLinkWasSent`. A live chase and the
 * reminders read the standing version's current link instead (`repairsAwaitingLandlord`).
 */
export async function quotePriceWasSent(scope: BusinessScope, versionId: string): Promise<boolean> {
  const statuses = await sendStatusesByKey(scope, await quoteVersionSendKeys(scope, [versionId]));
  return [...statuses.values()].some((status) => status === 'sent' || status === 'delivered');
}

/** The latest approved version whose price went to the customer by any link (`quotePriceWasSent`). */
export async function lastSentQuote(scope: BusinessScope, quoteId: string) {
  const versions = await scope.tx
    .select({ id: schema.quoteVersions.id })
    .from(schema.quoteVersions)
    .where(
      and(
        eq(schema.quoteVersions.businessId, scope.businessId),
        eq(schema.quoteVersions.quoteId, quoteId),
        isNotNull(schema.quoteVersions.approvedAt),
        isNotNull(schema.quoteVersions.approvedBy),
        inArray(schema.quoteVersions.status, ['approved', 'superseded']),
      ),
    )
    .orderBy(desc(schema.quoteVersions.versionNo));
  for (const version of versions)
    if (await quotePriceWasSent(scope, version.id)) return loadQuoteVersion(scope, version.id);
  return null;
}

/**
 * The job's approved version whose link has not gone yet, or null: what a turn sends as its reply
 * when the quote goes on that turn (the case moved to ready and Handy's price was approved, or a
 * confirmed change re-priced it).
 */
export async function unsentApprovedVersion(
  scope: BusinessScope,
  jobId: string,
): Promise<{ quoteId: string; versionId: string } | null> {
  const [standing] = await scope.tx
    .select({
      id: schema.quoteVersions.id,
      quoteId: schema.quoteVersions.quoteId,
      reissueKind: schema.quoteVersions.reissueKind,
      createdBy: schema.quoteVersions.createdBy,
      customerPartyId: schema.jobs.customerPartyId,
    })
    .from(schema.quoteVersions)
    .innerJoin(
      schema.quotes,
      and(
        eq(schema.quotes.businessId, schema.quoteVersions.businessId),
        eq(schema.quotes.id, schema.quoteVersions.quoteId),
      ),
    )
    .innerJoin(
      schema.jobs,
      and(eq(schema.jobs.businessId, schema.quotes.businessId), eq(schema.jobs.id, schema.quotes.jobId)),
    )
    .where(
      and(
        eq(schema.quoteVersions.businessId, scope.businessId),
        eq(schema.quotes.jobId, jobId),
        eq(schema.quoteVersions.status, 'approved'),
        isNotNull(schema.quoteVersions.approvedBy),
      ),
    )
    .orderBy(desc(schema.quoteVersions.versionNo))
    .limit(1);
  if (!standing) return null;
  // The customer's own refresh of her lapsed quote is made on its page, where she is reading it: it
  // has no link to send. A reissue Ben or the desk makes has not been shown to her yet, so it goes.
  if (standing.reissueKind && standing.createdBy === partyActor(standing.customerPartyId)) return null;
  if (await quoteLinkWasSent(scope, standing.id)) return null;
  return { quoteId: standing.quoteId, versionId: standing.id };
}

/** The message line for the cue the quote page leads with, or undefined where it has none. */
async function cueLineOfVersion(
  scope: BusinessScope,
  version: QuoteVersionView,
): Promise<string | undefined> {
  const [lead] = await cueKeysOfVersion(scope, version);
  return lead ? CUE_LINES[lead].message : undefined;
}
